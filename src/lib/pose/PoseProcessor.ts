/**
 * PoseProcessor - MediaPipe Holistic wrapper for pose and hand detection
 *
 * Features:
 * - Throttled inference for battery optimization
 * - Combined pose + hand landmark extraction
 * - Joint angle calculations
 * - Dominant hand detection
 */

import type { Landmark, HolisticResults, JointAngles, Point2D } from '$lib/types';
import { PoseLandmark, HandLandmark } from '$lib/types';

// MediaPipe types (loaded from CDN)
declare global {
  interface Window {
    Holistic: any;
    Camera: any;
  }
}

type HolisticCallback = (results: HolisticResults) => void;

export class PoseProcessor {
  private holistic: any = null;
  private camera: any = null;
  private isInitialized: boolean = false;
  private isProcessing: boolean = false;

  // Throttling
  private lastProcessTime: number = 0;
  private targetFps: number = 15; // Throttled for battery
  private readonly minFrameInterval: number;

  // Results
  private latestResults: HolisticResults | null = null;
  private callbacks: HolisticCallback[] = [];

  // Dominant hand tracking
  private dominantHand: 'left' | 'right' | null = null;
  private handConfidenceLeft: number = 0;
  private handConfidenceRight: number = 0;

  constructor(targetFps: number = 15) {
    this.targetFps = targetFps;
    this.minFrameInterval = 1000 / targetFps;
  }

  async initialize(videoElement: HTMLVideoElement): Promise<boolean> {
    if (this.isInitialized) return true;

    try {
      // Wait for MediaPipe to load
      await this.waitForMediaPipe();

      // Initialize Holistic
      this.holistic = new window.Holistic({
        locateFile: (file: string) => {
          return `https://cdn.jsdelivr.net/npm/@mediapipe/holistic/${file}`;
        }
      });

      this.holistic.setOptions({
        modelComplexity: 1,
        smoothLandmarks: true,
        enableSegmentation: false,
        smoothSegmentation: false,
        refineFaceLandmarks: false,
        minDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5
      });

      this.holistic.onResults((results: any) => this.handleResults(results));

      // Initialize camera
      this.camera = new window.Camera(videoElement, {
        onFrame: async () => {
          await this.processFrame(videoElement);
        },
        width: 640,
        height: 480
      });

      this.isInitialized = true;
      return true;
    } catch (error) {
      console.error('Failed to initialize PoseProcessor:', error);
      return false;
    }
  }

  private async waitForMediaPipe(): Promise<void> {
    const maxWait = 10000;
    const checkInterval = 100;
    let waited = 0;

    while (!window.Holistic || !window.Camera) {
      if (waited >= maxWait) {
        throw new Error('MediaPipe failed to load');
      }
      await new Promise(resolve => setTimeout(resolve, checkInterval));
      waited += checkInterval;
    }
  }

  private async processFrame(videoElement: HTMLVideoElement): Promise<void> {
    const now = performance.now();

    // Throttle processing
    if (now - this.lastProcessTime < this.minFrameInterval) {
      return;
    }

    if (this.isProcessing) return;

    this.isProcessing = true;
    this.lastProcessTime = now;

    try {
      await this.holistic.send({ image: videoElement });
    } catch (error) {
      console.error('Frame processing error:', error);
    } finally {
      this.isProcessing = false;
    }
  }

  private handleResults(results: any): void {
    const processed: HolisticResults = {
      poseLandmarks: results.poseLandmarks || null,
      leftHandLandmarks: results.leftHandLandmarks || null,
      rightHandLandmarks: results.rightHandLandmarks || null,
      faceLandmarks: results.faceLandmarks || null
    };

    // Update hand confidence
    if (processed.leftHandLandmarks) {
      this.handConfidenceLeft = 0.9 * this.handConfidenceLeft + 0.1;
    } else {
      this.handConfidenceLeft *= 0.95;
    }

    if (processed.rightHandLandmarks) {
      this.handConfidenceRight = 0.9 * this.handConfidenceRight + 0.1;
    } else {
      this.handConfidenceRight *= 0.95;
    }

    // Determine dominant hand
    if (this.handConfidenceRight > this.handConfidenceLeft + 0.1) {
      this.dominantHand = 'right';
    } else if (this.handConfidenceLeft > this.handConfidenceRight + 0.1) {
      this.dominantHand = 'left';
    }

    this.latestResults = processed;

    // Notify callbacks
    for (const callback of this.callbacks) {
      callback(processed);
    }
  }

  async start(): Promise<void> {
    if (!this.isInitialized) {
      throw new Error('PoseProcessor not initialized');
    }
    await this.camera.start();
  }

  stop(): void {
    if (this.camera) {
      this.camera.stop();
    }
  }

  onResults(callback: HolisticCallback): void {
    this.callbacks.push(callback);
  }

  removeCallback(callback: HolisticCallback): void {
    const index = this.callbacks.indexOf(callback);
    if (index > -1) {
      this.callbacks.splice(index, 1);
    }
  }

  getLatestResults(): HolisticResults | null {
    return this.latestResults;
  }

  getDominantHand(): 'left' | 'right' | null {
    return this.dominantHand;
  }

  /**
   * Get middle finger tip position from the active hand
   */
  getMiddleFingerTip(hand?: 'left' | 'right'): Landmark | null {
    if (!this.latestResults) return null;

    const useHand = hand || this.dominantHand || 'right';
    const landmarks = useHand === 'left'
      ? this.latestResults.leftHandLandmarks
      : this.latestResults.rightHandLandmarks;

    if (!landmarks || landmarks.length < 21) return null;

    return landmarks[HandLandmark.MIDDLE_FINGER_TIP];
  }

  /**
   * Get wrist position from pose landmarks (fallback when hand not detected)
   */
  getWristFromPose(hand: 'left' | 'right'): Landmark | null {
    if (!this.latestResults?.poseLandmarks) return null;

    const index = hand === 'left'
      ? PoseLandmark.LEFT_WRIST
      : PoseLandmark.RIGHT_WRIST;

    return this.latestResults.poseLandmarks[index];
  }

  /**
   * Calculate angle between three landmarks (in degrees)
   */
  static calculateAngle(a: Landmark, b: Landmark, c: Landmark): number {
    const radians = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(a.y - b.y, a.x - b.x);
    let angle = Math.abs(radians * 180 / Math.PI);
    if (angle > 180) angle = 360 - angle;
    return angle;
  }

  /**
   * Get all joint angles
   */
  getJointAngles(): JointAngles | null {
    const pose = this.latestResults?.poseLandmarks;
    if (!pose || pose.length < 33) return null;

    const calc = PoseProcessor.calculateAngle;

    return {
      leftElbow: calc(
        pose[PoseLandmark.LEFT_SHOULDER],
        pose[PoseLandmark.LEFT_ELBOW],
        pose[PoseLandmark.LEFT_WRIST]
      ),
      rightElbow: calc(
        pose[PoseLandmark.RIGHT_SHOULDER],
        pose[PoseLandmark.RIGHT_ELBOW],
        pose[PoseLandmark.RIGHT_WRIST]
      ),
      leftHip: calc(
        pose[PoseLandmark.LEFT_SHOULDER],
        pose[PoseLandmark.LEFT_HIP],
        pose[PoseLandmark.LEFT_KNEE]
      ),
      rightHip: calc(
        pose[PoseLandmark.RIGHT_SHOULDER],
        pose[PoseLandmark.RIGHT_HIP],
        pose[PoseLandmark.RIGHT_KNEE]
      ),
      leftKnee: calc(
        pose[PoseLandmark.LEFT_HIP],
        pose[PoseLandmark.LEFT_KNEE],
        pose[PoseLandmark.LEFT_ANKLE]
      ),
      rightKnee: calc(
        pose[PoseLandmark.RIGHT_HIP],
        pose[PoseLandmark.RIGHT_KNEE],
        pose[PoseLandmark.RIGHT_ANKLE]
      ),
      leftShoulder: calc(
        pose[PoseLandmark.LEFT_HIP],
        pose[PoseLandmark.LEFT_SHOULDER],
        pose[PoseLandmark.LEFT_ELBOW]
      ),
      rightShoulder: calc(
        pose[PoseLandmark.RIGHT_HIP],
        pose[PoseLandmark.RIGHT_SHOULDER],
        pose[PoseLandmark.RIGHT_ELBOW]
      )
    };
  }

  /**
   * Check if arm is straight (elbow angle > threshold)
   */
  isArmStraight(hand: 'left' | 'right', threshold: number = 160): boolean {
    const angles = this.getJointAngles();
    if (!angles) return false;

    const angle = hand === 'left' ? angles.leftElbow : angles.rightElbow;
    return angle > threshold;
  }

  /**
   * Check if hips are hinged (forward lean)
   */
  isHipsHinged(threshold: number = 140): boolean {
    const angles = this.getJointAngles();
    if (!angles) return false;

    const avgHipAngle = (angles.leftHip + angles.rightHip) / 2;
    return avgHipAngle < threshold;
  }

  /**
   * Get hip center position
   */
  getHipCenter(): Point2D | null {
    const pose = this.latestResults?.poseLandmarks;
    if (!pose) return null;

    const leftHip = pose[PoseLandmark.LEFT_HIP];
    const rightHip = pose[PoseLandmark.RIGHT_HIP];

    return {
      x: (leftHip.x + rightHip.x) / 2,
      y: (leftHip.y + rightHip.y) / 2
    };
  }

  /**
   * Get shoulder position
   */
  getShoulder(side: 'left' | 'right'): Landmark | null {
    const pose = this.latestResults?.poseLandmarks;
    if (!pose) return null;

    return pose[side === 'left' ? PoseLandmark.LEFT_SHOULDER : PoseLandmark.RIGHT_SHOULDER];
  }

  setTargetFps(fps: number): void {
    this.targetFps = fps;
  }

  destroy(): void {
    this.stop();
    this.callbacks = [];
    this.holistic = null;
    this.camera = null;
    this.isInitialized = false;
  }
}

export default PoseProcessor;
