# Iron Eye - Kettlebell Snatch VBT App

## Project Overview

Iron Eye is a velocity-based training (VBT) application for tracking kettlebell snatch performance using computer vision. Built with SvelteKit and MediaPipe Holistic.

## Architecture

### Core Components

```
src/
├── routes/
│   └── +page.svelte          # Main UI, camera loop, session orchestration
├── lib/
│   ├── machines/
│   │   └── SnatchStateMachine.ts   # Phase detection (FOUNDATIONAL_START → LOCKOUT)
│   ├── pose/
│   │   └── PoseProcessor.ts        # MediaPipe Holistic wrapper
│   ├── calibration/
│   │   └── VideoCalibrationSystem.ts  # Height calibration, pixel-to-meter conversion
│   ├── filters/
│   │   └── KalmanFingerTracker.ts  # Kalman filter for smooth velocity tracking
│   └── types/
│       └── index.ts               # TypeScript interfaces
```

### Key Design Decisions

1. **MediaPipe Holistic Only** - No object detection. All tracking uses pose + hand landmarks.
2. **Middle Finger Tip Tracking** - Velocity derived from hand landmark index 12 (MIDDLE_FINGER_TIP).
3. **Automatic Set Detection** - Sets start when finger lifts from floor, end when finger returns and goes static.
4. **Kalman Filtering** - Smooth velocity calculations, noise reduction.

## Snatch Phases

```
FOUNDATIONAL_START → HIKE_PASS → FLOAT_&_PUNCH → FIXATION → LOCKOUT → DROP
```

- **FOUNDATIONAL_START**: Static start position, hand near floor
- **HIKE_PASS**: Backswing, hip hinge engaged
- **FLOAT_&_PUNCH**: Explosive upward movement, hand punching through
- **FIXATION**: Catching the bell overhead
- **LOCKOUT**: Full extension, arm locked, brief hold
- **DROP**: Controlled descent to next rep or set end

## Calibration

1. User stands tall (arms at sides)
2. System measures ankle-to-nose distance in pixels
3. Applies head offset (~0.15m) for total height
4. Derives pixelsPerMeter for velocity calculations

## Tech Stack

- **SvelteKit** - Framework
- **MediaPipe Holistic** - Pose + Hand detection
- **Tailwind CSS** - Styling (copper accent theme)
- **TypeScript** - Type safety

## Styling

- Background: Black (#000)
- Panels: Dark gray (gray-900)
- Text: Light gray (gray-300)
- Accent: Copper (#b87333, approximated with orange-600/700)

## Commands

```bash
npm install
npm run dev
npm run build
```

## Environment Variables

```
NOTION_API_KEY=your_notion_api_key
NOTION_DATABASE_ID=your_database_id
```

## Performance Notes

- Holistic inference throttled to 15 FPS for battery optimization
- Canvas rendering at 30 FPS
- Mobile-first responsive design
