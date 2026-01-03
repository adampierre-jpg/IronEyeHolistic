/**
 * KalmanFingerTracker - Kalman filter for smooth finger position and velocity tracking
 * Used for calculating kettlebell velocity from middle finger tip movement
 */

import type { Point2D, TrackedPoint, TrailPoint } from '$lib/types';

interface KalmanState {
  x: number; // position x
  y: number; // position y
  vx: number; // velocity x
  vy: number; // velocity y
}

interface KalmanCovariance {
  xx: number;
  xy: number;
  xvx: number;
  xvy: number;
  yx: number;
  yy: number;
  yvx: number;
  yvy: number;
  vxx: number;
  vxy: number;
  vxvx: number;
  vxvy: number;
  vyx: number;
  vyy: number;
  vyvx: number;
  vyvy: number;
}

export class KalmanFingerTracker {
  private state: KalmanState;
  private covariance: KalmanCovariance;
  private lastTimestamp: number = 0;
  private initialized: boolean = false;

  // Kalman filter parameters
  private processNoise: number = 0.1; // Q - process noise
  private measurementNoise: number = 0.5; // R - measurement noise

  // Velocity history for smoothing
  private velocityHistory: number[] = [];
  private readonly velocityHistorySize: number = 5;

  // Trail for visualization
  private trail: TrailPoint[] = [];
  private readonly maxTrailLength: number = 30;
  private readonly trailDuration: number = 500; // ms

  // Static detection
  private staticThreshold: number = 0.02; // m/s
  private staticFrameCount: number = 0;
  private readonly staticFramesRequired: number = 10;

  // Conversion factor
  private pixelsPerMeter: number = 1;

  constructor() {
    this.state = { x: 0, y: 0, vx: 0, vy: 0 };
    this.covariance = this.initCovariance();
  }

  private initCovariance(): KalmanCovariance {
    const high = 1000;
    return {
      xx: high, xy: 0, xvx: 0, xvy: 0,
      yx: 0, yy: high, yvx: 0, yvy: 0,
      vxx: 0, vxy: 0, vxvx: high, vxvy: 0,
      vyx: 0, vyy: 0, vyvx: 0, vyvy: high
    };
  }

  setPixelsPerMeter(ppm: number): void {
    this.pixelsPerMeter = ppm;
  }

  update(measurement: Point2D, timestamp: number): TrackedPoint {
    const now = timestamp;

    if (!this.initialized) {
      this.state = {
        x: measurement.x,
        y: measurement.y,
        vx: 0,
        vy: 0
      };
      this.lastTimestamp = now;
      this.initialized = true;

      return {
        position: { x: measurement.x, y: measurement.y },
        velocity: { x: 0, y: 0 },
        speed: 0,
        acceleration: 0,
        timestamp: now
      };
    }

    // Calculate dt in seconds
    const dt = Math.max((now - this.lastTimestamp) / 1000, 0.001);
    this.lastTimestamp = now;

    // Prediction step
    const predictedState: KalmanState = {
      x: this.state.x + this.state.vx * dt,
      y: this.state.y + this.state.vy * dt,
      vx: this.state.vx,
      vy: this.state.vy
    };

    // Update covariance prediction (simplified)
    const Q = this.processNoise * dt;
    const predictedCov = { ...this.covariance };
    predictedCov.xx += Q;
    predictedCov.yy += Q;
    predictedCov.vxvx += Q;
    predictedCov.vyvy += Q;

    // Kalman gain calculation (simplified 2D)
    const R = this.measurementNoise;
    const Kx = predictedCov.xx / (predictedCov.xx + R);
    const Ky = predictedCov.yy / (predictedCov.yy + R);
    const Kvx = predictedCov.vxvx / (predictedCov.vxvx + R * 10);
    const Kvy = predictedCov.vyvy / (predictedCov.vyvy + R * 10);

    // Innovation (measurement residual)
    const innovationX = measurement.x - predictedState.x;
    const innovationY = measurement.y - predictedState.y;

    // State update
    this.state = {
      x: predictedState.x + Kx * innovationX,
      y: predictedState.y + Ky * innovationY,
      vx: predictedState.vx + Kvx * (innovationX / dt),
      vy: predictedState.vy + Kvy * (innovationY / dt)
    };

    // Covariance update (simplified)
    this.covariance.xx = (1 - Kx) * predictedCov.xx;
    this.covariance.yy = (1 - Ky) * predictedCov.yy;
    this.covariance.vxvx = (1 - Kvx) * predictedCov.vxvx;
    this.covariance.vyvy = (1 - Kvy) * predictedCov.vyvy;

    // Convert to meters for velocity
    const vxMeters = this.state.vx / this.pixelsPerMeter;
    const vyMeters = this.state.vy / this.pixelsPerMeter;
    const speed = Math.sqrt(vxMeters * vxMeters + vyMeters * vyMeters);

    // Update velocity history for smoothing
    this.velocityHistory.push(speed);
    if (this.velocityHistory.length > this.velocityHistorySize) {
      this.velocityHistory.shift();
    }
    const smoothedSpeed = this.velocityHistory.reduce((a, b) => a + b, 0) / this.velocityHistory.length;

    // Calculate acceleration
    const prevSpeed = this.velocityHistory.length > 1
      ? this.velocityHistory[this.velocityHistory.length - 2]
      : 0;
    const acceleration = (smoothedSpeed - prevSpeed) / dt;

    // Update static detection
    if (smoothedSpeed < this.staticThreshold) {
      this.staticFrameCount++;
    } else {
      this.staticFrameCount = 0;
    }

    // Update trail
    this.updateTrail(this.state.x, this.state.y, now);

    return {
      position: { x: this.state.x, y: this.state.y },
      velocity: { x: vxMeters, y: vyMeters },
      speed: smoothedSpeed,
      acceleration,
      timestamp: now
    };
  }

  private updateTrail(x: number, y: number, timestamp: number): void {
    // Add new point
    this.trail.push({ x, y, timestamp, opacity: 1.0 });

    // Remove old points and update opacity
    const cutoffTime = timestamp - this.trailDuration;
    this.trail = this.trail
      .filter(p => p.timestamp > cutoffTime)
      .map(p => ({
        ...p,
        opacity: Math.max(0, (p.timestamp - cutoffTime) / this.trailDuration)
      }));

    // Limit trail length
    if (this.trail.length > this.maxTrailLength) {
      this.trail = this.trail.slice(-this.maxTrailLength);
    }
  }

  getTrail(): TrailPoint[] {
    return [...this.trail];
  }

  isStatic(): boolean {
    return this.staticFrameCount >= this.staticFramesRequired;
  }

  getSpeed(): number {
    if (this.velocityHistory.length === 0) return 0;
    return this.velocityHistory.reduce((a, b) => a + b, 0) / this.velocityHistory.length;
  }

  getRawVelocity(): Point2D {
    return {
      x: this.state.vx / this.pixelsPerMeter,
      y: this.state.vy / this.pixelsPerMeter
    };
  }

  getPosition(): Point2D {
    return { x: this.state.x, y: this.state.y };
  }

  isMovingUp(): boolean {
    // In screen coordinates, negative vy means moving up
    return this.state.vy < -50 && this.getSpeed() > 0.1;
  }

  isMovingDown(): boolean {
    return this.state.vy > 50 && this.getSpeed() > 0.1;
  }

  reset(): void {
    this.initialized = false;
    this.state = { x: 0, y: 0, vx: 0, vy: 0 };
    this.covariance = this.initCovariance();
    this.velocityHistory = [];
    this.trail = [];
    this.staticFrameCount = 0;
    this.lastTimestamp = 0;
  }

  // Get peak velocity from recent history
  getPeakVelocity(): number {
    if (this.velocityHistory.length === 0) return 0;
    return Math.max(...this.velocityHistory);
  }
}

export default KalmanFingerTracker;
