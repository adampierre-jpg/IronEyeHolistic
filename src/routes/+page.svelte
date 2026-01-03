<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { browser } from '$app/environment';
  import type {
    HolisticResults,
    SnatchPhase,
    PhaseConditions,
    RepData,
    SetData,
    TrailPoint,
    CalibrationData
  } from '$lib/types';
  import { PoseLandmark, HandLandmark } from '$lib/types';
  import { KalmanFingerTracker } from '$lib/filters/KalmanFingerTracker';
  import { VideoCalibrationSystem } from '$lib/calibration/VideoCalibrationSystem';
  import { SnatchStateMachine } from '$lib/machines/SnatchStateMachine';

  // Session states
  type SessionState =
    | 'IDLE'
    | 'COUNTDOWN'
    | 'CALIBRATING'
    | 'READY'
    | 'ACTIVE_SET'
    | 'SET_COMPLETE';

  // State
  let sessionState: SessionState = 'IDLE';
  let countdownValue = 3;
  let currentPhase: SnatchPhase = 'IDLE';
  let conditions: PhaseConditions = {
    nearFloor: false,
    elbowStraight: false,
    hipsHinged: false,
    movingUp: false,
    lockoutHold: false,
    armOverhead: false,
    handBehindHip: false
  };

  // Tracking data
  let currentVelocity = 0;
  let peakVelocity = 0;
  let currentPower = 0;
  let repCount = 0;
  let setNumber = 1;
  let trail: TrailPoint[] = [];
  let completedSets: SetData[] = [];
  let currentSetReps: RepData[] = [];

  // UI state
  let showDebug = false;
  let showRecalibrate = false;
  let jointAngles: { leftElbow: number; rightElbow: number; leftHip: number; rightHip: number } | null = null;

  // DOM elements
  let videoElement: HTMLVideoElement;
  let canvasElement: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null = null;

  // Core systems
  let holisticInstance: any = null;
  let cameraInstance: any = null;
  let fingerTracker: KalmanFingerTracker;
  let calibration: VideoCalibrationSystem;
  let stateMachine: SnatchStateMachine;

  // Settings
  let userHeight = 1.75; // meters
  let kettlebellMass = 16; // kg
  let activeHand: 'left' | 'right' = 'right';

  // Animation
  let animationFrameId: number;
  let lastFrameTime = 0;
  const targetFps = 30;
  const frameInterval = 1000 / targetFps;

  // Colors
  const COPPER = '#b87333';
  const COPPER_LIGHT = '#d4956b';
  const DARK_PANEL = 'rgba(31, 31, 31, 0.9)';

  onMount(async () => {
    if (!browser) return;

    // Initialize systems
    fingerTracker = new KalmanFingerTracker();
    calibration = new VideoCalibrationSystem(userHeight);
    stateMachine = new SnatchStateMachine(kettlebellMass);

    // Set up state machine callbacks
    stateMachine.setOnRepComplete((rep) => {
      currentSetReps.push(rep);
      repCount = currentSetReps.length;
      peakVelocity = Math.max(peakVelocity, rep.peakVelocity);
    });

    stateMachine.setOnPhaseChange((phase, conds) => {
      currentPhase = phase;
      conditions = conds;
    });

    // Initialize canvas
    ctx = canvasElement.getContext('2d');

    // Load MediaPipe
    await loadMediaPipe();

    // Start render loop
    requestAnimationFrame(renderLoop);
  });

  onDestroy(() => {
    if (animationFrameId) {
      cancelAnimationFrame(animationFrameId);
    }
    if (cameraInstance) {
      cameraInstance.stop();
    }
  });

  async function loadMediaPipe() {
    // Load scripts dynamically
    const scripts = [
      'https://cdn.jsdelivr.net/npm/@mediapipe/camera_utils/camera_utils.js',
      'https://cdn.jsdelivr.net/npm/@mediapipe/holistic/holistic.js'
    ];

    for (const src of scripts) {
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = () => resolve();
        script.onerror = reject;
        document.head.appendChild(script);
      });
    }

    // Wait for globals to be available
    await new Promise<void>((resolve) => {
      const check = () => {
        if (window.Holistic && window.Camera) {
          resolve();
        } else {
          setTimeout(check, 100);
        }
      };
      check();
    });
  }

  async function startSession() {
    sessionState = 'COUNTDOWN';
    countdownValue = 3;

    // Start camera first
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: 640, height: 480 }
      });
      videoElement.srcObject = stream;
      await videoElement.play();

      // Initialize Holistic
      holisticInstance = new window.Holistic({
        locateFile: (file: string) =>
          `https://cdn.jsdelivr.net/npm/@mediapipe/holistic/${file}`
      });

      holisticInstance.setOptions({
        modelComplexity: 1,
        smoothLandmarks: true,
        enableSegmentation: false,
        refineFaceLandmarks: false,
        minDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5
      });

      holisticInstance.onResults(handleHolisticResults);

      // Start camera processing
      cameraInstance = new window.Camera(videoElement, {
        onFrame: async () => {
          if (holisticInstance && sessionState !== 'IDLE') {
            await holisticInstance.send({ image: videoElement });
          }
        },
        width: 640,
        height: 480
      });

      await cameraInstance.start();
    } catch (err) {
      console.error('Camera error:', err);
      sessionState = 'IDLE';
      return;
    }

    // Countdown
    for (let i = 3; i > 0; i--) {
      countdownValue = i;
      await new Promise((r) => setTimeout(r, 1000));
    }

    // Start calibration
    sessionState = 'CALIBRATING';
    calibration.startCalibration();
  }

  function handleHolisticResults(results: any) {
    const processed: HolisticResults = {
      poseLandmarks: results.poseLandmarks || null,
      leftHandLandmarks: results.leftHandLandmarks || null,
      rightHandLandmarks: results.rightHandLandmarks || null,
      faceLandmarks: results.faceLandmarks || null
    };

    // Handle calibration
    if (sessionState === 'CALIBRATING' && processed.poseLandmarks) {
      const complete = calibration.addSample(processed.poseLandmarks);
      if (complete) {
        const calData = calibration.getCalibrationData();
        if (calData) {
          fingerTracker.setPixelsPerMeter(calData.pixelsPerMeter * canvasElement.height);
        }
        sessionState = 'READY';
      }
      return;
    }

    // Handle active tracking
    if (sessionState === 'READY' || sessionState === 'ACTIVE_SET') {
      processFrame(processed);
    }
  }

  function processFrame(results: HolisticResults) {
    const now = performance.now();

    // Get finger position
    const handLandmarks =
      activeHand === 'left'
        ? results.leftHandLandmarks
        : results.rightHandLandmarks;

    let fingerPos: { x: number; y: number } | null = null;

    if (handLandmarks && handLandmarks.length > HandLandmark.MIDDLE_FINGER_TIP) {
      const tip = handLandmarks[HandLandmark.MIDDLE_FINGER_TIP];
      fingerPos = {
        x: tip.x * canvasElement.width,
        y: tip.y * canvasElement.height
      };
    } else if (results.poseLandmarks) {
      // Fallback to wrist
      const wristIdx =
        activeHand === 'left' ? PoseLandmark.LEFT_WRIST : PoseLandmark.RIGHT_WRIST;
      const wrist = results.poseLandmarks[wristIdx];
      fingerPos = {
        x: wrist.x * canvasElement.width,
        y: wrist.y * canvasElement.height
      };
    }

    if (fingerPos) {
      const tracked = fingerTracker.update(fingerPos, now);
      currentVelocity = tracked.speed;
      trail = fingerTracker.getTrail();

      // Check for set start/end
      if (sessionState === 'READY') {
        if (fingerTracker.isMovingUp() && conditions.nearFloor) {
          sessionState = 'ACTIVE_SET';
          stateMachine.startSet();
          peakVelocity = 0;
          currentSetReps = [];
          repCount = 0;
        }
      } else if (sessionState === 'ACTIVE_SET') {
        // Check for set end
        if (
          fingerTracker.isStatic() &&
          calibration.isNearFloor(fingerPos.y / canvasElement.height)
        ) {
          showRecalibrate = true;
          // End set after prolonged static at floor
          if (fingerTracker.isStatic()) {
            // Could add timer here for auto-end
          }
        } else {
          showRecalibrate = false;
        }
      }
    }

    // Update state machine
    if (sessionState === 'ACTIVE_SET' && results.poseLandmarks) {
      stateMachine.update(results, fingerTracker, calibration, activeHand);
      currentPhase = stateMachine.getPhase();
      conditions = stateMachine.getConditions();
      peakVelocity = Math.max(peakVelocity, stateMachine.getPeakVelocity());
      repCount = stateMachine.getCurrentRepNumber();

      // Calculate power
      currentPower = kettlebellMass * 9.81 * currentVelocity;
    }

    // Get joint angles for debug
    if (showDebug && results.poseLandmarks) {
      jointAngles = calculateAngles(results.poseLandmarks);
    }
  }

  function calculateAngles(pose: any[]) {
    const calcAngle = (a: any, b: any, c: any) => {
      const rad = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(a.y - b.y, a.x - b.x);
      let angle = Math.abs(rad * (180 / Math.PI));
      if (angle > 180) angle = 360 - angle;
      return Math.round(angle);
    };

    return {
      leftElbow: calcAngle(
        pose[PoseLandmark.LEFT_SHOULDER],
        pose[PoseLandmark.LEFT_ELBOW],
        pose[PoseLandmark.LEFT_WRIST]
      ),
      rightElbow: calcAngle(
        pose[PoseLandmark.RIGHT_SHOULDER],
        pose[PoseLandmark.RIGHT_ELBOW],
        pose[PoseLandmark.RIGHT_WRIST]
      ),
      leftHip: calcAngle(
        pose[PoseLandmark.LEFT_SHOULDER],
        pose[PoseLandmark.LEFT_HIP],
        pose[PoseLandmark.LEFT_KNEE]
      ),
      rightHip: calcAngle(
        pose[PoseLandmark.RIGHT_SHOULDER],
        pose[PoseLandmark.RIGHT_HIP],
        pose[PoseLandmark.RIGHT_KNEE]
      )
    };
  }

  function renderLoop(timestamp: number) {
    animationFrameId = requestAnimationFrame(renderLoop);

    const elapsed = timestamp - lastFrameTime;
    if (elapsed < frameInterval) return;
    lastFrameTime = timestamp - (elapsed % frameInterval);

    if (!ctx || !canvasElement) return;

    // Clear
    ctx.clearRect(0, 0, canvasElement.width, canvasElement.height);

    // Draw video (mirrored)
    if (videoElement && videoElement.readyState >= 2) {
      ctx.save();
      ctx.scale(-1, 1);
      ctx.drawImage(videoElement, -canvasElement.width, 0, canvasElement.width, canvasElement.height);
      ctx.restore();
    }

    // Draw trail
    drawTrail();

    // Draw debug overlay
    if (showDebug) {
      drawDebugSkeleton();
    }
  }

  function drawTrail() {
    if (!ctx || trail.length < 2) return;

    ctx.beginPath();
    ctx.moveTo(canvasElement.width - trail[0].x, trail[0].y);

    for (let i = 1; i < trail.length; i++) {
      const p = trail[i];
      ctx.lineTo(canvasElement.width - p.x, p.y);
    }

    ctx.strokeStyle = COPPER;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.7;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function drawDebugSkeleton() {
    if (!ctx) return;

    const results = holisticInstance?._latestResults;
    if (!results?.poseLandmarks) return;

    const pose = results.poseLandmarks;
    const w = canvasElement.width;
    const h = canvasElement.height;

    const drawLine = (i1: number, i2: number) => {
      const p1 = pose[i1];
      const p2 = pose[i2];
      if (!p1 || !p2) return;

      ctx!.beginPath();
      ctx!.moveTo(w - p1.x * w, p1.y * h);
      ctx!.lineTo(w - p2.x * w, p2.y * h);
      ctx!.strokeStyle = COPPER;
      ctx!.lineWidth = 2;
      ctx!.stroke();
    };

    // Draw skeleton connections
    // Arms
    drawLine(PoseLandmark.LEFT_SHOULDER, PoseLandmark.LEFT_ELBOW);
    drawLine(PoseLandmark.LEFT_ELBOW, PoseLandmark.LEFT_WRIST);
    drawLine(PoseLandmark.RIGHT_SHOULDER, PoseLandmark.RIGHT_ELBOW);
    drawLine(PoseLandmark.RIGHT_ELBOW, PoseLandmark.RIGHT_WRIST);

    // Torso
    drawLine(PoseLandmark.LEFT_SHOULDER, PoseLandmark.RIGHT_SHOULDER);
    drawLine(PoseLandmark.LEFT_SHOULDER, PoseLandmark.LEFT_HIP);
    drawLine(PoseLandmark.RIGHT_SHOULDER, PoseLandmark.RIGHT_HIP);
    drawLine(PoseLandmark.LEFT_HIP, PoseLandmark.RIGHT_HIP);

    // Legs
    drawLine(PoseLandmark.LEFT_HIP, PoseLandmark.LEFT_KNEE);
    drawLine(PoseLandmark.LEFT_KNEE, PoseLandmark.LEFT_ANKLE);
    drawLine(PoseLandmark.RIGHT_HIP, PoseLandmark.RIGHT_KNEE);
    drawLine(PoseLandmark.RIGHT_KNEE, PoseLandmark.RIGHT_ANKLE);

    // Draw angle labels
    if (jointAngles) {
      const drawAngle = (idx: number, angle: number) => {
        const p = pose[idx];
        if (!p) return;
        ctx!.font = '12px monospace';
        ctx!.fillStyle = COPPER_LIGHT;
        ctx!.fillText(`${angle}°`, w - p.x * w + 5, p.y * h - 5);
      };

      drawAngle(PoseLandmark.LEFT_ELBOW, jointAngles.leftElbow);
      drawAngle(PoseLandmark.RIGHT_ELBOW, jointAngles.rightElbow);
      drawAngle(PoseLandmark.LEFT_HIP, jointAngles.leftHip);
      drawAngle(PoseLandmark.RIGHT_HIP, jointAngles.rightHip);
    }
  }

  async function endSet() {
    if (sessionState !== 'ACTIVE_SET') return;

    const reps = stateMachine.endSet();

    const setData: SetData = {
      setNumber,
      reps,
      totalWork: reps.reduce((sum, r) => sum + r.work, 0),
      avgPeakVelocity: reps.length > 0 ? reps.reduce((sum, r) => sum + r.peakVelocity, 0) / reps.length : 0,
      startTime: reps[0]?.timestamp || Date.now(),
      endTime: Date.now(),
      hand: activeHand
    };

    completedSets.push(setData);
    completedSets = completedSets;

    // Silent Notion POST
    postToNotion(setData);

    setNumber++;
    sessionState = 'READY';
    showRecalibrate = true;
  }

  async function postToNotion(setData: SetData) {
    // This would use environment variables in production
    // Silent fail - don't interrupt UX
    try {
      // Placeholder for Notion API call
      console.log('Would POST to Notion:', setData);
    } catch (e) {
      console.warn('Notion POST failed:', e);
    }
  }

  function exportCSV() {
    const headers = ['Set', 'Rep', 'Peak Velocity (m/s)', 'Mean Velocity (m/s)', 'Peak Power (W)', 'Work (J)', 'Duration (ms)', 'Hand'];
    const rows = completedSets.flatMap((set) =>
      set.reps.map((rep) => [
        set.setNumber,
        rep.repNumber,
        rep.peakVelocity.toFixed(2),
        rep.meanVelocity.toFixed(2),
        rep.peakPower.toFixed(1),
        rep.work.toFixed(1),
        rep.duration.toFixed(0),
        set.hand
      ])
    );

    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ironeye-session-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function recalibrate() {
    sessionState = 'COUNTDOWN';
    countdownValue = 3;

    for (let i = 3; i > 0; i--) {
      countdownValue = i;
      await new Promise((r) => setTimeout(r, 1000));
    }

    calibration.startCalibration();
    sessionState = 'CALIBRATING';
    showRecalibrate = false;
  }

  function toggleHand() {
    activeHand = activeHand === 'left' ? 'right' : 'left';
  }

  function getPhaseColor(phase: SnatchPhase): string {
    const colors: Record<SnatchPhase, string> = {
      IDLE: 'text-gray-500',
      FOUNDATIONAL_START: 'text-orange-600',
      HIKE_PASS: 'text-orange-500',
      FLOAT_AND_PUNCH: 'text-orange-400',
      FIXATION: 'text-orange-300',
      LOCKOUT: 'text-green-400',
      DROP: 'text-gray-400'
    };
    return colors[phase] || 'text-gray-400';
  }
</script>

<svelte:head>
  <title>Iron Eye - VBT Snatch Tracker</title>
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
</svelte:head>

<div class="min-h-screen bg-black text-gray-300 flex flex-col">
  <!-- Header -->
  <header class="flex items-center justify-between p-4 bg-gray-900/80">
    <h1 class="text-xl font-bold tracking-tight">
      <span class="text-orange-600">IRON</span> EYE
    </h1>

    <div class="flex items-center gap-4">
      {#if sessionState !== 'IDLE'}
        <button
          on:click={() => (showDebug = !showDebug)}
          class="px-3 py-1 text-sm border border-orange-600/50 rounded hover:bg-orange-600/20 transition-colors font-mono"
        >
          {showDebug ? 'HIDE' : 'DEBUG'}
        </button>
      {/if}
    </div>
  </header>

  <!-- Main Content -->
  <main class="flex-1 relative">
    <!-- Video/Canvas Container -->
    <div class="relative w-full aspect-[4/3] max-h-[70vh] bg-gray-900">
      <video bind:this={videoElement} class="hidden" playsinline muted></video>
      <canvas
        bind:this={canvasElement}
        width={640}
        height={480}
        class="w-full h-full object-contain"
      ></canvas>

      <!-- Countdown Overlay -->
      {#if sessionState === 'COUNTDOWN'}
        <div class="absolute inset-0 flex items-center justify-center bg-black/70">
          <span class="text-8xl font-bold text-orange-600 animate-pulse">
            {countdownValue}
          </span>
        </div>
      {/if}

      <!-- Calibrating Overlay -->
      {#if sessionState === 'CALIBRATING'}
        <div class="absolute inset-0 flex flex-col items-center justify-center bg-black/70">
          <p class="text-2xl text-gray-300 mb-4">Stand Tall</p>
          <div class="w-48 h-2 bg-gray-700 rounded-full overflow-hidden">
            <div
              class="h-full bg-orange-600 transition-all duration-200"
              style="width: {calibration?.getProgress() * 100 || 0}%"
            ></div>
          </div>
          <p class="text-sm text-gray-500 mt-2">Calibrating height...</p>
        </div>
      {/if}

      <!-- Stats Overlay (Top Left) -->
      {#if sessionState === 'ACTIVE_SET' || sessionState === 'READY'}
        <div class="absolute top-4 left-4 space-y-2">
          <div class="bg-gray-900/80 px-4 py-2 rounded">
            <p class="text-xs text-gray-500 uppercase tracking-wider">Velocity</p>
            <p class="text-3xl font-mono text-orange-600">
              {currentVelocity.toFixed(2)}
              <span class="text-sm text-gray-500">m/s</span>
            </p>
          </div>

          <div class="bg-gray-900/80 px-4 py-2 rounded">
            <p class="text-xs text-gray-500 uppercase tracking-wider">Peak</p>
            <p class="text-2xl font-mono text-orange-500">
              {peakVelocity.toFixed(2)}
              <span class="text-sm text-gray-500">m/s</span>
            </p>
          </div>

          {#if sessionState === 'ACTIVE_SET'}
            <div class="bg-gray-900/80 px-4 py-2 rounded">
              <p class="text-xs text-gray-500 uppercase tracking-wider">Reps</p>
              <p class="text-2xl font-mono text-gray-300">{repCount}</p>
            </div>
          {/if}
        </div>
      {/if}

      <!-- Phase Indicator (Top Right) -->
      {#if sessionState === 'ACTIVE_SET'}
        <div class="absolute top-4 right-4 bg-gray-900/80 px-4 py-2 rounded">
          <p class="text-xs text-gray-500 uppercase tracking-wider">Phase</p>
          <p class="text-lg font-mono {getPhaseColor(currentPhase)}">
            {currentPhase.replace(/_/g, ' ')}
          </p>
        </div>
      {/if}

      <!-- Recalibrate Button -->
      {#if showRecalibrate && sessionState === 'READY'}
        <div class="absolute bottom-20 left-1/2 -translate-x-1/2">
          <button
            on:click={recalibrate}
            class="px-4 py-2 bg-gray-800 border border-orange-600/50 rounded text-sm hover:bg-orange-600/20 transition-colors"
          >
            Recalibrate
          </button>
        </div>
      {/if}

      <!-- Debug Dashboard -->
      {#if showDebug && (sessionState === 'ACTIVE_SET' || sessionState === 'READY')}
        <div class="absolute bottom-0 left-0 right-0 bg-gray-900/90 p-4">
          <div class="flex flex-wrap gap-4 text-xs font-mono">
            <div class="flex items-center gap-2">
              <span class={conditions.nearFloor ? 'text-green-400' : 'text-red-400'}>
                {conditions.nearFloor ? '✓' : '✗'}
              </span>
              <span class="text-gray-400">Near Floor</span>
            </div>
            <div class="flex items-center gap-2">
              <span class={conditions.elbowStraight ? 'text-green-400' : 'text-red-400'}>
                {conditions.elbowStraight ? '✓' : '✗'}
              </span>
              <span class="text-gray-400">Elbow Straight</span>
            </div>
            <div class="flex items-center gap-2">
              <span class={conditions.hipsHinged ? 'text-green-400' : 'text-red-400'}>
                {conditions.hipsHinged ? '✓' : '✗'}
              </span>
              <span class="text-gray-400">Hips Hinged</span>
            </div>
            <div class="flex items-center gap-2">
              <span class={conditions.movingUp ? 'text-green-400' : 'text-red-400'}>
                {conditions.movingUp ? '✓' : '✗'}
              </span>
              <span class="text-gray-400">Moving Up</span>
            </div>
            <div class="flex items-center gap-2">
              <span class={conditions.lockoutHold ? 'text-green-400' : 'text-red-400'}>
                {conditions.lockoutHold ? '✓' : '✗'}
              </span>
              <span class="text-gray-400">Lockout Hold</span>
            </div>
          </div>

          {#if jointAngles}
            <div class="mt-2 flex gap-4 text-xs font-mono text-orange-500">
              <span>L.Elbow: {jointAngles.leftElbow}°</span>
              <span>R.Elbow: {jointAngles.rightElbow}°</span>
              <span>L.Hip: {jointAngles.leftHip}°</span>
              <span>R.Hip: {jointAngles.rightHip}°</span>
            </div>
          {/if}
        </div>
      {/if}
    </div>

    <!-- Controls -->
    <div class="p-4 bg-gray-900/80 space-y-4">
      {#if sessionState === 'IDLE'}
        <div class="flex flex-col gap-4">
          <div class="flex items-center gap-4">
            <label class="text-sm text-gray-500">Height (m):</label>
            <input
              type="number"
              bind:value={userHeight}
              step="0.01"
              min="1.0"
              max="2.5"
              class="w-20 px-2 py-1 bg-gray-800 border border-gray-700 rounded text-center font-mono"
            />

            <label class="text-sm text-gray-500">KB (kg):</label>
            <input
              type="number"
              bind:value={kettlebellMass}
              step="2"
              min="4"
              max="48"
              class="w-16 px-2 py-1 bg-gray-800 border border-gray-700 rounded text-center font-mono"
            />
          </div>

          <button
            on:click={startSession}
            class="w-full py-4 bg-orange-600 hover:bg-orange-700 text-white font-bold rounded-lg transition-colors text-lg"
          >
            START SESSION
          </button>
        </div>
      {/if}

      {#if sessionState === 'READY'}
        <div class="text-center">
          <p class="text-gray-400">Position kettlebell and begin when ready</p>
          <p class="text-sm text-gray-600 mt-1">Set will auto-start on first lift</p>
        </div>

        <div class="flex gap-4">
          <button
            on:click={toggleHand}
            class="flex-1 py-3 border border-orange-600/50 rounded hover:bg-orange-600/20 transition-colors"
          >
            Hand: <span class="font-bold text-orange-600 uppercase">{activeHand}</span>
          </button>
        </div>
      {/if}

      {#if sessionState === 'ACTIVE_SET'}
        <button
          on:click={endSet}
          class="w-full py-4 bg-gray-800 border-2 border-orange-600 hover:bg-orange-600/20 text-orange-600 font-bold rounded-lg transition-colors"
        >
          END SET
        </button>
      {/if}

      {#if completedSets.length > 0}
        <div class="border-t border-gray-800 pt-4">
          <div class="flex items-center justify-between mb-2">
            <h3 class="text-sm text-gray-500 uppercase tracking-wider">Completed Sets</h3>
            <button
              on:click={exportCSV}
              class="text-xs px-3 py-1 border border-gray-700 rounded hover:border-orange-600/50 transition-colors"
            >
              Export CSV
            </button>
          </div>

          <div class="space-y-2">
            {#each completedSets as set}
              <div class="flex items-center justify-between bg-gray-800/50 px-3 py-2 rounded text-sm">
                <span class="text-gray-400">Set {set.setNumber}</span>
                <span class="font-mono">{set.reps.length} reps</span>
                <span class="font-mono text-orange-600">{set.avgPeakVelocity.toFixed(2)} m/s avg</span>
                <span class="text-xs text-gray-600 uppercase">{set.hand}</span>
              </div>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  </main>
</div>

<style>
  /* Tailwind handles all styles - this block intentionally minimal */
</style>
