/**
 * VideoCalibrationSystem - Height-based calibration for pixel-to-meter conversion
 *
 * Calibration Process:
 * 1. User stands tall with arms at sides
 * 2. System measures ankle-to-nose distance in pixels
 * 3. Applies head offset (~0.15m) for estimated total height
 * 4. Uses user's known height to calculate pixelsPerMeter
 */

import type { Landmark, CalibrationData } from '$lib/types';
import { PoseLandmark } from '$lib/types';

interface CalibrationSample {
  ankleY: number;
  noseY: number;
  timestamp: number;
}

export class VideoCalibrationSystem {
  private samples: CalibrationSample[] = [];
  private readonly requiredSamples: number = 15;
  private readonly headOffset: number = 0.15; // meters above nose to top of head
  private readonly defaultHeight: number = 1.75; // meters - average height fallback

  private userHeightMeters: number;
  private calibrationData: CalibrationData | null = null;
  private isCalibrating: boolean = false;

  constructor(userHeightMeters?: number) {
    this.userHeightMeters = userHeightMeters || this.defaultHeight;
  }

  setUserHeight(heightMeters: number): void {
    this.userHeightMeters = heightMeters;
  }

  startCalibration(): void {
    this.samples = [];
    this.isCalibrating = true;
    this.calibrationData = null;
  }

  stopCalibration(): void {
    this.isCalibrating = false;
  }

  /**
   * Add a calibration sample from pose landmarks
   * User should be standing tall with arms at sides
   */
  addSample(poseLandmarks: Landmark[]): boolean {
    if (!this.isCalibrating) return false;
    if (!poseLandmarks || poseLandmarks.length < 33) return false;

    const nose = poseLandmarks[PoseLandmark.NOSE];
    const leftAnkle = poseLandmarks[PoseLandmark.LEFT_ANKLE];
    const rightAnkle = poseLandmarks[PoseLandmark.RIGHT_ANKLE];

    // Check visibility
    if (!nose || !leftAnkle || !rightAnkle) return false;
    if ((nose.visibility || 0) < 0.5) return false;
    if ((leftAnkle.visibility || 0) < 0.3 && (rightAnkle.visibility || 0) < 0.3) return false;

    // Use the more visible ankle, or average if both visible
    let ankleY: number;
    const leftVis = leftAnkle.visibility || 0;
    const rightVis = rightAnkle.visibility || 0;

    if (leftVis > 0.3 && rightVis > 0.3) {
      ankleY = (leftAnkle.y + rightAnkle.y) / 2;
    } else if (leftVis > rightVis) {
      ankleY = leftAnkle.y;
    } else {
      ankleY = rightAnkle.y;
    }

    this.samples.push({
      ankleY,
      noseY: nose.y,
      timestamp: Date.now()
    });

    // Check if we have enough samples
    if (this.samples.length >= this.requiredSamples) {
      this.computeCalibration();
      this.isCalibrating = false;
      return true; // Calibration complete
    }

    return false;
  }

  private computeCalibration(): void {
    if (this.samples.length < this.requiredSamples) return;

    // Calculate median values for robustness
    const sortedAnkleY = [...this.samples.map(s => s.ankleY)].sort((a, b) => a - b);
    const sortedNoseY = [...this.samples.map(s => s.noseY)].sort((a, b) => a - b);

    const medianAnkleY = sortedAnkleY[Math.floor(sortedAnkleY.length / 2)];
    const medianNoseY = sortedNoseY[Math.floor(sortedNoseY.length / 2)];

    // Distance from ankle to nose in normalized coordinates (0-1)
    // In screen coords, Y increases downward, so ankle > nose when standing
    const ankleToNosePixels = Math.abs(medianAnkleY - medianNoseY);

    // Estimated height from ankle to nose (user height minus head offset)
    const ankleToNoseMeters = this.userHeightMeters - this.headOffset;

    // Calculate pixels per meter (in normalized coordinates, multiply by canvas height later)
    const pixelsPerMeter = ankleToNosePixels / ankleToNoseMeters;

    this.calibrationData = {
      pixelsPerMeter,
      userHeightMeters: this.userHeightMeters,
      floorY: medianAnkleY,
      ceilingY: medianNoseY - (this.headOffset * pixelsPerMeter),
      isCalibrated: true
    };
  }

  getCalibrationData(): CalibrationData | null {
    return this.calibrationData;
  }

  isCalibrated(): boolean {
    return this.calibrationData?.isCalibrated || false;
  }

  getProgress(): number {
    return Math.min(1, this.samples.length / this.requiredSamples);
  }

  isCurrentlyCalibrating(): boolean {
    return this.isCalibrating;
  }

  /**
   * Convert normalized Y coordinate to meters from floor
   */
  normalizedToMeters(normalizedY: number): number {
    if (!this.calibrationData) return 0;
    const { floorY, pixelsPerMeter } = this.calibrationData;
    return (floorY - normalizedY) / pixelsPerMeter;
  }

  /**
   * Get the floor Y position in normalized coordinates
   */
  getFloorY(): number {
    return this.calibrationData?.floorY || 0.9;
  }

  /**
   * Check if a point is near the floor
   */
  isNearFloor(normalizedY: number, thresholdMeters: number = 0.3): boolean {
    if (!this.calibrationData) return normalizedY > 0.8;
    const metersFromFloor = this.normalizedToMeters(normalizedY);
    return metersFromFloor < thresholdMeters;
  }

  /**
   * Check if a point is overhead (above shoulder height)
   */
  isOverhead(normalizedY: number, shoulderY: number): boolean {
    return normalizedY < shoulderY;
  }

  /**
   * Get calibration for absolute pixel coordinates (after denormalization)
   */
  getPixelCalibration(canvasHeight: number): {
    pixelsPerMeter: number;
    floorY: number;
  } {
    if (!this.calibrationData) {
      return {
        pixelsPerMeter: canvasHeight / 2, // Assume ~2m visible height
        floorY: canvasHeight * 0.9
      };
    }

    return {
      pixelsPerMeter: this.calibrationData.pixelsPerMeter * canvasHeight,
      floorY: this.calibrationData.floorY * canvasHeight
    };
  }

  reset(): void {
    this.samples = [];
    this.calibrationData = null;
    this.isCalibrating = false;
  }

  /**
   * Quick recalibration with fewer samples
   */
  startQuickRecalibration(): void {
    this.samples = [];
    this.isCalibrating = true;
  }

  /**
   * Export calibration data for storage
   */
  exportCalibration(): string {
    return JSON.stringify(this.calibrationData);
  }

  /**
   * Import calibration data from storage
   */
  importCalibration(data: string): boolean {
    try {
      const parsed = JSON.parse(data) as CalibrationData;
      if (parsed.isCalibrated && parsed.pixelsPerMeter > 0) {
        this.calibrationData = parsed;
        return true;
      }
    } catch {
      console.error('Failed to import calibration data');
    }
    return false;
  }
}

export default VideoCalibrationSystem;
