// Iron Eye VBT Types

export interface Point2D {
  x: number;
  y: number;
}

export interface Point3D extends Point2D {
  z: number;
}

export interface Landmark extends Point3D {
  visibility?: number;
}

export interface HolisticResults {
  poseLandmarks: Landmark[] | null;
  leftHandLandmarks: Landmark[] | null;
  rightHandLandmarks: Landmark[] | null;
  faceLandmarks: Landmark[] | null;
}

export interface TrackedPoint {
  position: Point2D;
  velocity: Point2D;
  speed: number; // m/s
  acceleration: number; // m/s²
  timestamp: number;
}

export interface CalibrationData {
  pixelsPerMeter: number;
  userHeightMeters: number;
  floorY: number;
  ceilingY: number;
  isCalibrated: boolean;
}

export type SnatchPhase =
  | 'IDLE'
  | 'FOUNDATIONAL_START'
  | 'HIKE_PASS'
  | 'FLOAT_AND_PUNCH'
  | 'FIXATION'
  | 'LOCKOUT'
  | 'DROP';

export interface PhaseConditions {
  nearFloor: boolean;
  elbowStraight: boolean;
  hipsHinged: boolean;
  movingUp: boolean;
  lockoutHold: boolean;
  armOverhead: boolean;
  handBehindHip: boolean;
}

export interface RepData {
  repNumber: number;
  peakVelocity: number; // m/s
  meanVelocity: number; // m/s
  peakPower: number; // W
  work: number; // J
  duration: number; // ms
  timestamp: number;
  phases: {
    phase: SnatchPhase;
    startTime: number;
    endTime: number;
  }[];
}

export interface SetData {
  setNumber: number;
  reps: RepData[];
  totalWork: number;
  avgPeakVelocity: number;
  startTime: number;
  endTime: number;
  hand: 'left' | 'right';
}

export interface SessionData {
  sessionId: string;
  startTime: number;
  endTime?: number;
  sets: SetData[];
  calibration: CalibrationData;
}

export interface DebugCondition {
  label: string;
  met: boolean;
}

export interface TrailPoint {
  x: number;
  y: number;
  timestamp: number;
  opacity: number;
}

export interface JointAngles {
  leftElbow: number;
  rightElbow: number;
  leftHip: number;
  rightHip: number;
  leftKnee: number;
  rightKnee: number;
  leftShoulder: number;
  rightShoulder: number;
}

// MediaPipe Pose Landmark indices
export enum PoseLandmark {
  NOSE = 0,
  LEFT_EYE_INNER = 1,
  LEFT_EYE = 2,
  LEFT_EYE_OUTER = 3,
  RIGHT_EYE_INNER = 4,
  RIGHT_EYE = 5,
  RIGHT_EYE_OUTER = 6,
  LEFT_EAR = 7,
  RIGHT_EAR = 8,
  MOUTH_LEFT = 9,
  MOUTH_RIGHT = 10,
  LEFT_SHOULDER = 11,
  RIGHT_SHOULDER = 12,
  LEFT_ELBOW = 13,
  RIGHT_ELBOW = 14,
  LEFT_WRIST = 15,
  RIGHT_WRIST = 16,
  LEFT_PINKY = 17,
  RIGHT_PINKY = 18,
  LEFT_INDEX = 19,
  RIGHT_INDEX = 20,
  LEFT_THUMB = 21,
  RIGHT_THUMB = 22,
  LEFT_HIP = 23,
  RIGHT_HIP = 24,
  LEFT_KNEE = 25,
  RIGHT_KNEE = 26,
  LEFT_ANKLE = 27,
  RIGHT_ANKLE = 28,
  LEFT_HEEL = 29,
  RIGHT_HEEL = 30,
  LEFT_FOOT_INDEX = 31,
  RIGHT_FOOT_INDEX = 32
}

// MediaPipe Hand Landmark indices
export enum HandLandmark {
  WRIST = 0,
  THUMB_CMC = 1,
  THUMB_MCP = 2,
  THUMB_IP = 3,
  THUMB_TIP = 4,
  INDEX_FINGER_MCP = 5,
  INDEX_FINGER_PIP = 6,
  INDEX_FINGER_DIP = 7,
  INDEX_FINGER_TIP = 8,
  MIDDLE_FINGER_MCP = 9,
  MIDDLE_FINGER_PIP = 10,
  MIDDLE_FINGER_DIP = 11,
  MIDDLE_FINGER_TIP = 12,
  RING_FINGER_MCP = 13,
  RING_FINGER_PIP = 14,
  RING_FINGER_DIP = 15,
  RING_FINGER_TIP = 16,
  PINKY_MCP = 17,
  PINKY_PIP = 18,
  PINKY_DIP = 19,
  PINKY_TIP = 20
}
