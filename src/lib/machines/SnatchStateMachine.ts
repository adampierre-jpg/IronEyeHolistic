/**
 * SnatchStateMachine - Phase detection for kettlebell snatch movement
 *
 * Phases:
 * IDLE → FOUNDATIONAL_START → HIKE_PASS → FLOAT_AND_PUNCH → FIXATION → LOCKOUT → DROP → (repeat or IDLE)
 *
 * Uses MediaPipe Holistic landmarks for phase detection:
 * - Hand position relative to body
 * - Hip hinge angle
 * - Arm extension
 * - Velocity direction
 */

import type { SnatchPhase, PhaseConditions, Landmark, RepData, HolisticResults } from '$lib/types';
import { PoseLandmark, HandLandmark } from '$lib/types';
import type { KalmanFingerTracker } from '$lib/filters/KalmanFingerTracker';
import type { VideoCalibrationSystem } from '$lib/calibration/VideoCalibrationSystem';

interface PhaseTransition {
  from: SnatchPhase;
  to: SnatchPhase;
  timestamp: number;
}

interface RepPhaseRecord {
  phase: SnatchPhase;
  startTime: number;
  endTime: number;
}

export class SnatchStateMachine {
  private currentPhase: SnatchPhase = 'IDLE';
  private previousPhase: SnatchPhase = 'IDLE';
  private phaseStartTime: number = 0;
  private conditions: PhaseConditions;

  // Rep tracking
  private currentRepNumber: number = 0;
  private repStartTime: number = 0;
  private repPhases: RepPhaseRecord[] = [];
  private completedReps: RepData[] = [];

  // Velocity tracking for rep
  private peakVelocity: number = 0;
  private velocitySum: number = 0;
  private velocitySamples: number = 0;

  // Physics
  private workAccumulator: number = 0;
  private lastHeight: number = 0;
  private kettlebellMass: number = 16; // kg default

  // Phase timing thresholds
  private readonly lockoutHoldTime: number = 200; // ms
  private lockoutStartTime: number = 0;

  // Transition history
  private transitions: PhaseTransition[] = [];

  // Callbacks
  private onRepComplete?: (rep: RepData) => void;
  private onPhaseChange?: (phase: SnatchPhase, conditions: PhaseConditions) => void;

  constructor(kettlebellMass: number = 16) {
    this.kettlebellMass = kettlebellMass;
    this.conditions = this.getDefaultConditions();
  }

  private getDefaultConditions(): PhaseConditions {
    return {
      nearFloor: false,
      elbowStraight: false,
      hipsHinged: false,
      movingUp: false,
      lockoutHold: false,
      armOverhead: false,
      handBehindHip: false
    };
  }

  setKettlebellMass(mass: number): void {
    this.kettlebellMass = mass;
  }

  setOnRepComplete(callback: (rep: RepData) => void): void {
    this.onRepComplete = callback;
  }

  setOnPhaseChange(callback: (phase: SnatchPhase, conditions: PhaseConditions) => void): void {
    this.onPhaseChange = callback;
  }

  /**
   * Main update function - call every frame with current state
   */
  update(
    results: HolisticResults,
    tracker: KalmanFingerTracker,
    calibration: VideoCalibrationSystem,
    hand: 'left' | 'right'
  ): SnatchPhase {
    const now = performance.now();
    const pose = results.poseLandmarks;
    const handLandmarks = hand === 'left' ? results.leftHandLandmarks : results.rightHandLandmarks;

    if (!pose || pose.length < 33) {
      return this.currentPhase;
    }

    // Get key landmarks
    const shoulder = pose[hand === 'left' ? PoseLandmark.LEFT_SHOULDER : PoseLandmark.RIGHT_SHOULDER];
    const elbow = pose[hand === 'left' ? PoseLandmark.LEFT_ELBOW : PoseLandmark.RIGHT_ELBOW];
    const wrist = pose[hand === 'left' ? PoseLandmark.LEFT_WRIST : PoseLandmark.RIGHT_WRIST];
    const hip = pose[hand === 'left' ? PoseLandmark.LEFT_HIP : PoseLandmark.RIGHT_HIP];
    const knee = pose[hand === 'left' ? PoseLandmark.LEFT_KNEE : PoseLandmark.RIGHT_KNEE];

    // Get hand position (prefer hand landmarks, fallback to wrist)
    let handPos: { x: number; y: number };
    if (handLandmarks && handLandmarks.length > HandLandmark.MIDDLE_FINGER_TIP) {
      const finger = handLandmarks[HandLandmark.MIDDLE_FINGER_TIP];
      handPos = { x: finger.x, y: finger.y };
    } else {
      handPos = { x: wrist.x, y: wrist.y };
    }

    // Update conditions
    this.updateConditions(
      handPos,
      shoulder,
      elbow,
      wrist,
      hip,
      knee,
      pose,
      tracker,
      calibration,
      now
    );

    // Determine next phase
    const nextPhase = this.determineNextPhase(now);

    // Handle phase transition
    if (nextPhase !== this.currentPhase) {
      this.transitionTo(nextPhase, now);
    }

    // Track physics during movement
    this.updatePhysics(handPos, tracker, calibration);

    return this.currentPhase;
  }

  private updateConditions(
    handPos: { x: number; y: number },
    shoulder: Landmark,
    elbow: Landmark,
    wrist: Landmark,
    hip: Landmark,
    knee: Landmark,
    pose: Landmark[],
    tracker: KalmanFingerTracker,
    calibration: VideoCalibrationSystem,
    now: number
  ): void {
    // Near floor check
    this.conditions.nearFloor = calibration.isNearFloor(handPos.y, 0.35);

    // Elbow straight check (angle > 160°)
    const elbowAngle = this.calculateAngle(shoulder, elbow, wrist);
    this.conditions.elbowStraight = elbowAngle > 160;

    // Hips hinged check (hip angle < 140°)
    const hipAngle = this.calculateAngle(shoulder, hip, knee);
    this.conditions.hipsHinged = hipAngle < 140;

    // Moving up check (negative velocity in screen coords means up)
    this.conditions.movingUp = tracker.isMovingUp();

    // Arm overhead check (hand above shoulder)
    this.conditions.armOverhead = handPos.y < shoulder.y - 0.1;

    // Hand behind hip check (for hike pass)
    this.conditions.handBehindHip = handPos.x < hip.x - 0.05 || handPos.x > hip.x + 0.05;
    // Check if hand is behind the body plane
    if (pose[PoseLandmark.LEFT_HIP] && pose[PoseLandmark.RIGHT_HIP]) {
      const hipCenterX = (pose[PoseLandmark.LEFT_HIP].x + pose[PoseLandmark.RIGHT_HIP].x) / 2;
      this.conditions.handBehindHip = Math.abs(handPos.x - hipCenterX) > 0.15;
    }

    // Lockout hold check
    if (this.conditions.armOverhead && this.conditions.elbowStraight && tracker.isStatic()) {
      if (this.lockoutStartTime === 0) {
        this.lockoutStartTime = now;
      }
      this.conditions.lockoutHold = (now - this.lockoutStartTime) > this.lockoutHoldTime;
    } else {
      this.lockoutStartTime = 0;
      this.conditions.lockoutHold = false;
    }
  }

  private calculateAngle(a: Landmark, b: Landmark, c: Landmark): number {
    const radians = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(a.y - b.y, a.x - b.x);
    let angle = Math.abs(radians * 180 / Math.PI);
    if (angle > 180) angle = 360 - angle;
    return angle;
  }

  private determineNextPhase(now: number): SnatchPhase {
    const c = this.conditions;
    const phaseDuration = now - this.phaseStartTime;

    switch (this.currentPhase) {
      case 'IDLE':
        // Transition to start when hand is near floor and static
        if (c.nearFloor && !c.movingUp) {
          return 'FOUNDATIONAL_START';
        }
        break;

      case 'FOUNDATIONAL_START':
        // Transition to hike pass when hand moves back and hips hinge
        if (c.hipsHinged || c.handBehindHip) {
          return 'HIKE_PASS';
        }
        // Direct transition to float if moving up fast
        if (c.movingUp && !c.nearFloor) {
          return 'FLOAT_AND_PUNCH';
        }
        break;

      case 'HIKE_PASS':
        // Transition to float when moving up
        if (c.movingUp && !c.hipsHinged) {
          return 'FLOAT_AND_PUNCH';
        }
        // Return to start if not moving
        if (c.nearFloor && phaseDuration > 500) {
          return 'FOUNDATIONAL_START';
        }
        break;

      case 'FLOAT_AND_PUNCH':
        // Transition to fixation when arm goes overhead
        if (c.armOverhead) {
          return 'FIXATION';
        }
        // Fall back if movement stops
        if (!c.movingUp && c.nearFloor) {
          return 'FOUNDATIONAL_START';
        }
        break;

      case 'FIXATION':
        // Transition to lockout when arm is straight overhead
        if (c.elbowStraight && c.armOverhead) {
          return 'LOCKOUT';
        }
        // Handle failed catch
        if (!c.armOverhead && phaseDuration > 300) {
          return 'DROP';
        }
        break;

      case 'LOCKOUT':
        // Transition to drop after hold
        if (c.lockoutHold) {
          // Complete the rep
          this.completeRep(now);
          return 'DROP';
        }
        // Early drop
        if (!c.armOverhead) {
          this.completeRep(now);
          return 'DROP';
        }
        break;

      case 'DROP':
        // Return to start for next rep
        if (c.nearFloor) {
          return 'FOUNDATIONAL_START';
        }
        // Stay in drop while descending
        break;
    }

    return this.currentPhase;
  }

  private transitionTo(newPhase: SnatchPhase, timestamp: number): void {
    // Record phase for rep
    if (this.currentPhase !== 'IDLE' && this.currentPhase !== 'DROP') {
      this.repPhases.push({
        phase: this.currentPhase,
        startTime: this.phaseStartTime,
        endTime: timestamp
      });
    }

    // Record transition
    this.transitions.push({
      from: this.currentPhase,
      to: newPhase,
      timestamp
    });

    // Handle rep start
    if (this.currentPhase === 'IDLE' && newPhase === 'FOUNDATIONAL_START') {
      this.startNewRep(timestamp);
    }

    // Update state
    this.previousPhase = this.currentPhase;
    this.currentPhase = newPhase;
    this.phaseStartTime = timestamp;

    // Notify callback
    if (this.onPhaseChange) {
      this.onPhaseChange(newPhase, this.conditions);
    }
  }

  private startNewRep(timestamp: number): void {
    this.currentRepNumber++;
    this.repStartTime = timestamp;
    this.repPhases = [];
    this.peakVelocity = 0;
    this.velocitySum = 0;
    this.velocitySamples = 0;
    this.workAccumulator = 0;
    this.lastHeight = 0;
  }

  private completeRep(timestamp: number): void {
    if (this.repStartTime === 0) return;

    // Add final phase
    this.repPhases.push({
      phase: this.currentPhase,
      startTime: this.phaseStartTime,
      endTime: timestamp
    });

    const rep: RepData = {
      repNumber: this.currentRepNumber,
      peakVelocity: this.peakVelocity,
      meanVelocity: this.velocitySamples > 0 ? this.velocitySum / this.velocitySamples : 0,
      peakPower: this.calculatePeakPower(),
      work: this.workAccumulator,
      duration: timestamp - this.repStartTime,
      timestamp: this.repStartTime,
      phases: [...this.repPhases]
    };

    this.completedReps.push(rep);

    if (this.onRepComplete) {
      this.onRepComplete(rep);
    }

    // Reset for next rep
    this.repStartTime = timestamp;
    this.repPhases = [];
    this.peakVelocity = 0;
    this.velocitySum = 0;
    this.velocitySamples = 0;
    this.workAccumulator = 0;
  }

  private updatePhysics(
    handPos: { x: number; y: number },
    tracker: KalmanFingerTracker,
    calibration: VideoCalibrationSystem
  ): void {
    // Only track during concentric phase
    if (!['HIKE_PASS', 'FLOAT_AND_PUNCH', 'FIXATION'].includes(this.currentPhase)) {
      return;
    }

    const speed = tracker.getSpeed();
    const velocity = tracker.getRawVelocity();

    // Track velocity stats
    if (speed > this.peakVelocity) {
      this.peakVelocity = speed;
    }
    this.velocitySum += speed;
    this.velocitySamples++;

    // Calculate work (W = F * d = m * g * Δh + 0.5 * m * Δv²)
    const currentHeight = calibration.normalizedToMeters(handPos.y);
    if (this.lastHeight > 0 && currentHeight > this.lastHeight) {
      const heightChange = currentHeight - this.lastHeight;
      const gravitationalWork = this.kettlebellMass * 9.81 * heightChange;
      this.workAccumulator += gravitationalWork;
    }
    this.lastHeight = currentHeight;
  }

  private calculatePeakPower(): number {
    // P = F * v = m * g * v (simplified for vertical movement)
    return this.kettlebellMass * 9.81 * this.peakVelocity;
  }

  getPhase(): SnatchPhase {
    return this.currentPhase;
  }

  getConditions(): PhaseConditions {
    return { ...this.conditions };
  }

  getCompletedReps(): RepData[] {
    return [...this.completedReps];
  }

  getCurrentRepNumber(): number {
    return this.currentRepNumber;
  }

  getPeakVelocity(): number {
    return this.peakVelocity;
  }

  getPhaseProgress(): number {
    // Return progress through current phase (0-1)
    const now = performance.now();
    const duration = now - this.phaseStartTime;
    const maxPhaseDuration = 1000; // 1 second typical max
    return Math.min(1, duration / maxPhaseDuration);
  }

  isInSet(): boolean {
    return this.currentPhase !== 'IDLE';
  }

  reset(): void {
    this.currentPhase = 'IDLE';
    this.previousPhase = 'IDLE';
    this.phaseStartTime = 0;
    this.currentRepNumber = 0;
    this.repStartTime = 0;
    this.repPhases = [];
    this.completedReps = [];
    this.peakVelocity = 0;
    this.velocitySum = 0;
    this.velocitySamples = 0;
    this.workAccumulator = 0;
    this.lastHeight = 0;
    this.lockoutStartTime = 0;
    this.transitions = [];
    this.conditions = this.getDefaultConditions();
  }

  // Start a new set
  startSet(): void {
    this.reset();
    this.currentPhase = 'IDLE';
  }

  // End current set
  endSet(): RepData[] {
    if (this.currentPhase !== 'IDLE') {
      this.completeRep(performance.now());
    }
    const reps = this.getCompletedReps();
    this.reset();
    return reps;
  }

  // Force transition to IDLE (for set end detection)
  forceIdle(): void {
    if (this.currentPhase !== 'IDLE') {
      this.transitionTo('IDLE', performance.now());
    }
  }

  getTransitions(): PhaseTransition[] {
    return [...this.transitions];
  }
}

export default SnatchStateMachine;
