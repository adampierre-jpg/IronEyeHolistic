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
  let showSetHistory = false;
  let jointAngles: { leftElbow: number; rightElbow: number; leftHip: number; rightHip: number } | null = null;

  // DOM elements
  let videoElement: HTMLVideoElement;
  let canvasElement: HTMLCanvasElement;
  let containerElement: HTMLDivElement;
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

  // Canvas sizing
  let canvasWidth = 640;
  let canvasHeight = 480;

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

    // Handle resize
    handleResize();
    window.addEventListener('resize', handleResize);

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
    if (browser) {
      window.removeEventListener('resize', handleResize);
    }
  });

  function handleResize() {
    if (!containerElement) return;
    const rect = containerElement.getBoundingClientRect();
    canvasWidth = rect.width;
    canvasHeight = rect.height;
    if (canvasElement) {
      canvasElement.width = canvasWidth;
      canvasElement.height = canvasHeight;
    }
  }

  async function loadMediaPipe() {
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

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      });
      videoElement.srcObject = stream;
      await videoElement.play();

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

      cameraInstance = new window.Camera(videoElement, {
        onFrame: async () => {
          if (holisticInstance && sessionState !== 'IDLE') {
            await holisticInstance.send({ image: videoElement });
          }
        },
        width: 1280,
        height: 720
      });

      await cameraInstance.start();
    } catch (err) {
      console.error('Camera error:', err);
      sessionState = 'IDLE';
      return;
    }

    for (let i = 3; i > 0; i--) {
      countdownValue = i;
      await new Promise((r) => setTimeout(r, 1000));
    }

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

    if (sessionState === 'CALIBRATING' && processed.poseLandmarks) {
      const complete = calibration.addSample(processed.poseLandmarks);
      if (complete) {
        const calData = calibration.getCalibrationData();
        if (calData) {
          fingerTracker.setPixelsPerMeter(calData.pixelsPerMeter * canvasHeight);
        }
        sessionState = 'READY';
      }
      return;
    }

    if (sessionState === 'READY' || sessionState === 'ACTIVE_SET') {
      processFrame(processed);
    }
  }

  function processFrame(results: HolisticResults) {
    const now = performance.now();

    const handLandmarks =
      activeHand === 'left'
        ? results.leftHandLandmarks
        : results.rightHandLandmarks;

    let fingerPos: { x: number; y: number } | null = null;

    if (handLandmarks && handLandmarks.length > HandLandmark.MIDDLE_FINGER_TIP) {
      const tip = handLandmarks[HandLandmark.MIDDLE_FINGER_TIP];
      fingerPos = {
        x: tip.x * canvasWidth,
        y: tip.y * canvasHeight
      };
    } else if (results.poseLandmarks) {
      const wristIdx =
        activeHand === 'left' ? PoseLandmark.LEFT_WRIST : PoseLandmark.RIGHT_WRIST;
      const wrist = results.poseLandmarks[wristIdx];
      fingerPos = {
        x: wrist.x * canvasWidth,
        y: wrist.y * canvasHeight
      };
    }

    if (fingerPos) {
      const tracked = fingerTracker.update(fingerPos, now);
      currentVelocity = tracked.speed;
      trail = fingerTracker.getTrail();

      if (sessionState === 'READY') {
        if (fingerTracker.isMovingUp() && conditions.nearFloor) {
          sessionState = 'ACTIVE_SET';
          stateMachine.startSet();
          peakVelocity = 0;
          currentSetReps = [];
          repCount = 0;
        }
      } else if (sessionState === 'ACTIVE_SET') {
        if (
          fingerTracker.isStatic() &&
          calibration.isNearFloor(fingerPos.y / canvasHeight)
        ) {
          showRecalibrate = true;
        } else {
          showRecalibrate = false;
        }
      }
    }

    if (sessionState === 'ACTIVE_SET' && results.poseLandmarks) {
      stateMachine.update(results, fingerTracker, calibration, activeHand);
      currentPhase = stateMachine.getPhase();
      conditions = stateMachine.getConditions();
      peakVelocity = Math.max(peakVelocity, stateMachine.getPeakVelocity());
      repCount = stateMachine.getCurrentRepNumber();
      currentPower = kettlebellMass * 9.81 * currentVelocity;
    }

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

    ctx.clearRect(0, 0, canvasWidth, canvasHeight);

    if (videoElement && videoElement.readyState >= 2) {
      ctx.save();
      ctx.scale(-1, 1);
      ctx.drawImage(videoElement, -canvasWidth, 0, canvasWidth, canvasHeight);
      ctx.restore();
    }

    drawTrail();

    if (showDebug) {
      drawDebugSkeleton();
    }
  }

  function drawTrail() {
    if (!ctx || trail.length < 2) return;

    ctx.beginPath();
    ctx.moveTo(canvasWidth - trail[0].x, trail[0].y);

    for (let i = 1; i < trail.length; i++) {
      const p = trail[i];
      ctx.lineTo(canvasWidth - p.x, p.y);
    }

    ctx.strokeStyle = COPPER;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.8;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function drawDebugSkeleton() {
    if (!ctx) return;

    const results = holisticInstance?._latestResults;
    if (!results?.poseLandmarks) return;

    const pose = results.poseLandmarks;

    const drawLine = (i1: number, i2: number) => {
      const p1 = pose[i1];
      const p2 = pose[i2];
      if (!p1 || !p2) return;

      ctx!.beginPath();
      ctx!.moveTo(canvasWidth - p1.x * canvasWidth, p1.y * canvasHeight);
      ctx!.lineTo(canvasWidth - p2.x * canvasWidth, p2.y * canvasHeight);
      ctx!.strokeStyle = COPPER;
      ctx!.lineWidth = 2;
      ctx!.stroke();
    };

    drawLine(PoseLandmark.LEFT_SHOULDER, PoseLandmark.LEFT_ELBOW);
    drawLine(PoseLandmark.LEFT_ELBOW, PoseLandmark.LEFT_WRIST);
    drawLine(PoseLandmark.RIGHT_SHOULDER, PoseLandmark.RIGHT_ELBOW);
    drawLine(PoseLandmark.RIGHT_ELBOW, PoseLandmark.RIGHT_WRIST);
    drawLine(PoseLandmark.LEFT_SHOULDER, PoseLandmark.RIGHT_SHOULDER);
    drawLine(PoseLandmark.LEFT_SHOULDER, PoseLandmark.LEFT_HIP);
    drawLine(PoseLandmark.RIGHT_SHOULDER, PoseLandmark.RIGHT_HIP);
    drawLine(PoseLandmark.LEFT_HIP, PoseLandmark.RIGHT_HIP);
    drawLine(PoseLandmark.LEFT_HIP, PoseLandmark.LEFT_KNEE);
    drawLine(PoseLandmark.LEFT_KNEE, PoseLandmark.LEFT_ANKLE);
    drawLine(PoseLandmark.RIGHT_HIP, PoseLandmark.RIGHT_KNEE);
    drawLine(PoseLandmark.RIGHT_KNEE, PoseLandmark.RIGHT_ANKLE);

    if (jointAngles) {
      const drawAngle = (idx: number, angle: number) => {
        const p = pose[idx];
        if (!p) return;
        ctx!.font = '14px monospace';
        ctx!.fillStyle = COPPER_LIGHT;
        ctx!.fillText(`${angle}°`, canvasWidth - p.x * canvasWidth + 8, p.y * canvasHeight - 8);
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

    postToNotion(setData);

    setNumber++;
    sessionState = 'READY';
    showRecalibrate = true;
  }

  async function postToNotion(setData: SetData) {
    try {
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
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
</svelte:head>

<!-- Fullscreen container -->
<div
  bind:this={containerElement}
  class="fixed inset-0 bg-black overflow-hidden"
>
  <!-- Hidden video element -->
  <video bind:this={videoElement} class="hidden" playsinline muted></video>

  <!-- Fullscreen canvas -->
  <canvas
    bind:this={canvasElement}
    width={canvasWidth}
    height={canvasHeight}
    class="absolute inset-0 w-full h-full object-cover"
  ></canvas>

  <!-- Safe area wrapper for all overlays -->
  <div class="absolute inset-0 flex flex-col pointer-events-none" style="padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);">

    <!-- TOP BAR: Logo + Debug toggle -->
    <div class="flex items-center justify-between p-3 pointer-events-auto">
      <h1 class="text-lg font-bold tracking-tight drop-shadow-lg">
        <span class="text-orange-600">IRON</span><span class="text-gray-300"> EYE</span>
      </h1>

      {#if sessionState !== 'IDLE'}
        <button
          on:click={() => (showDebug = !showDebug)}
          class="px-3 py-1.5 text-xs font-mono bg-black/50 border border-orange-600/50 rounded-full backdrop-blur-sm active:bg-orange-600/30"
        >
          {showDebug ? 'HIDE' : 'DEBUG'}
        </button>
      {/if}
    </div>

    <!-- MIDDLE: Main content area (flex-1) -->
    <div class="flex-1 relative">

      <!-- IDLE: Start screen overlay -->
      {#if sessionState === 'IDLE'}
        <div class="absolute inset-0 flex flex-col items-center justify-center bg-black/60 backdrop-blur-sm pointer-events-auto">
          <h2 class="text-3xl font-bold text-orange-600 mb-8">IRON EYE</h2>

          <div class="w-72 space-y-4 px-4">
            <div class="flex items-center justify-between bg-black/50 rounded-lg px-4 py-3">
              <label class="text-sm text-gray-400">Height</label>
              <div class="flex items-center gap-2">
                <input
                  type="number"
                  bind:value={userHeight}
                  step="0.01"
                  min="1.0"
                  max="2.5"
                  class="w-20 px-2 py-1 bg-gray-800/80 border border-gray-700 rounded text-center font-mono text-white"
                />
                <span class="text-gray-500 text-sm">m</span>
              </div>
            </div>

            <div class="flex items-center justify-between bg-black/50 rounded-lg px-4 py-3">
              <label class="text-sm text-gray-400">Kettlebell</label>
              <div class="flex items-center gap-2">
                <input
                  type="number"
                  bind:value={kettlebellMass}
                  step="2"
                  min="4"
                  max="48"
                  class="w-16 px-2 py-1 bg-gray-800/80 border border-gray-700 rounded text-center font-mono text-white"
                />
                <span class="text-gray-500 text-sm">kg</span>
              </div>
            </div>

            <button
              on:click={startSession}
              class="w-full py-4 mt-4 bg-orange-600 active:bg-orange-700 text-white font-bold rounded-xl text-lg shadow-lg shadow-orange-600/30"
            >
              START SESSION
            </button>
          </div>
        </div>
      {/if}

      <!-- COUNTDOWN overlay -->
      {#if sessionState === 'COUNTDOWN'}
        <div class="absolute inset-0 flex items-center justify-center bg-black/70 pointer-events-auto">
          <span class="text-9xl font-bold text-orange-600 animate-pulse drop-shadow-2xl">
            {countdownValue}
          </span>
        </div>
      {/if}

      <!-- CALIBRATING overlay -->
      {#if sessionState === 'CALIBRATING'}
        <div class="absolute inset-0 flex flex-col items-center justify-center bg-black/70 pointer-events-auto">
          <p class="text-3xl text-white font-bold mb-6 drop-shadow-lg">Stand Tall</p>
          <div class="w-56 h-3 bg-gray-800 rounded-full overflow-hidden shadow-inner">
            <div
              class="h-full bg-orange-600 transition-all duration-200 shadow-lg"
              style="width: {calibration?.getProgress() * 100 || 0}%"
            ></div>
          </div>
          <p class="text-sm text-gray-400 mt-3">Calibrating height...</p>
        </div>
      {/if}

      <!-- STATS: Top-left velocity display -->
      {#if sessionState === 'ACTIVE_SET' || sessionState === 'READY'}
        <div class="absolute top-2 left-3 space-y-2 pointer-events-none">
          <div class="bg-black/60 backdrop-blur-sm px-4 py-2 rounded-xl">
            <p class="text-[10px] text-gray-500 uppercase tracking-wider">Velocity</p>
            <p class="text-4xl font-mono text-orange-600 font-bold leading-tight">
              {currentVelocity.toFixed(2)}
            </p>
            <p class="text-xs text-gray-500">m/s</p>
          </div>

          <div class="bg-black/60 backdrop-blur-sm px-4 py-2 rounded-xl">
            <p class="text-[10px] text-gray-500 uppercase tracking-wider">Peak</p>
            <p class="text-2xl font-mono text-orange-500 font-bold leading-tight">
              {peakVelocity.toFixed(2)}
            </p>
          </div>
        </div>
      {/if}

      <!-- REP COUNTER: Top-right -->
      {#if sessionState === 'ACTIVE_SET'}
        <div class="absolute top-2 right-3 pointer-events-none">
          <div class="bg-black/60 backdrop-blur-sm px-5 py-3 rounded-xl text-center">
            <p class="text-5xl font-mono text-white font-bold">{repCount}</p>
            <p class="text-[10px] text-gray-500 uppercase tracking-wider">Reps</p>
          </div>
        </div>
      {/if}

      <!-- PHASE: Below rep counter -->
      {#if sessionState === 'ACTIVE_SET'}
        <div class="absolute top-28 right-3 pointer-events-none">
          <div class="bg-black/60 backdrop-blur-sm px-3 py-2 rounded-lg">
            <p class="text-xs font-mono {getPhaseColor(currentPhase)}">
              {currentPhase.replace(/_/g, ' ')}
            </p>
          </div>
        </div>
      {/if}

      <!-- READY state: Hand toggle + instructions -->
      {#if sessionState === 'READY'}
        <div class="absolute top-2 right-3 pointer-events-auto">
          <button
            on:click={toggleHand}
            class="bg-black/60 backdrop-blur-sm px-4 py-2 rounded-xl border border-orange-600/50 active:bg-orange-600/30"
          >
            <p class="text-[10px] text-gray-500 uppercase">Hand</p>
            <p class="text-lg font-bold text-orange-600 uppercase">{activeHand}</p>
          </button>
        </div>

        <div class="absolute bottom-32 left-0 right-0 flex justify-center pointer-events-none">
          <div class="bg-black/60 backdrop-blur-sm px-6 py-3 rounded-xl text-center">
            <p class="text-gray-300 text-sm">Position kettlebell</p>
            <p class="text-gray-500 text-xs mt-1">Auto-starts on first lift</p>
          </div>
        </div>
      {/if}

      <!-- RECALIBRATE button (when static at floor) -->
      {#if showRecalibrate && (sessionState === 'READY' || sessionState === 'ACTIVE_SET')}
        <div class="absolute bottom-32 left-1/2 -translate-x-1/2 pointer-events-auto">
          <button
            on:click={recalibrate}
            class="px-5 py-2 bg-black/60 backdrop-blur-sm border border-orange-600/50 rounded-full text-sm text-gray-300 active:bg-orange-600/30"
          >
            Recalibrate
          </button>
        </div>
      {/if}
    </div>

    <!-- BOTTOM BAR -->
    <div class="p-3 pointer-events-auto">

      <!-- END SET button -->
      {#if sessionState === 'ACTIVE_SET'}
        <button
          on:click={endSet}
          class="w-full py-4 bg-black/60 backdrop-blur-sm border-2 border-orange-600 text-orange-600 font-bold rounded-xl text-lg active:bg-orange-600/30"
        >
          END SET
        </button>
      {/if}

      <!-- History toggle + Export (when sets completed) -->
      {#if completedSets.length > 0 && sessionState !== 'IDLE'}
        <div class="flex gap-3 mt-3">
          <button
            on:click={() => showSetHistory = !showSetHistory}
            class="flex-1 py-3 bg-black/60 backdrop-blur-sm border border-gray-700 rounded-xl text-sm text-gray-400 active:bg-gray-800/80"
          >
            {showSetHistory ? 'Hide' : 'History'} ({completedSets.length})
          </button>
          <button
            on:click={exportCSV}
            class="px-6 py-3 bg-black/60 backdrop-blur-sm border border-gray-700 rounded-xl text-sm text-gray-400 active:bg-gray-800/80"
          >
            CSV
          </button>
        </div>
      {/if}
    </div>

    <!-- DEBUG DASHBOARD (bottom overlay) -->
    {#if showDebug && (sessionState === 'ACTIVE_SET' || sessionState === 'READY')}
      <div class="absolute bottom-24 left-3 right-3 bg-black/80 backdrop-blur-sm rounded-xl p-3 pointer-events-none">
        <div class="grid grid-cols-3 gap-2 text-xs font-mono">
          <div class="flex items-center gap-1.5">
            <span class={conditions.nearFloor ? 'text-green-400' : 'text-red-500'}>●</span>
            <span class="text-gray-400">Floor</span>
          </div>
          <div class="flex items-center gap-1.5">
            <span class={conditions.elbowStraight ? 'text-green-400' : 'text-red-500'}>●</span>
            <span class="text-gray-400">Elbow</span>
          </div>
          <div class="flex items-center gap-1.5">
            <span class={conditions.hipsHinged ? 'text-green-400' : 'text-red-500'}>●</span>
            <span class="text-gray-400">Hips</span>
          </div>
          <div class="flex items-center gap-1.5">
            <span class={conditions.movingUp ? 'text-green-400' : 'text-red-500'}>●</span>
            <span class="text-gray-400">Up</span>
          </div>
          <div class="flex items-center gap-1.5">
            <span class={conditions.lockoutHold ? 'text-green-400' : 'text-red-500'}>●</span>
            <span class="text-gray-400">Lock</span>
          </div>
          <div class="flex items-center gap-1.5">
            <span class={conditions.armOverhead ? 'text-green-400' : 'text-red-500'}>●</span>
            <span class="text-gray-400">Over</span>
          </div>
        </div>

        {#if jointAngles}
          <div class="mt-2 pt-2 border-t border-gray-700 flex justify-between text-[10px] font-mono text-orange-500">
            <span>L.E {jointAngles.leftElbow}°</span>
            <span>R.E {jointAngles.rightElbow}°</span>
            <span>L.H {jointAngles.leftHip}°</span>
            <span>R.H {jointAngles.rightHip}°</span>
          </div>
        {/if}
      </div>
    {/if}

    <!-- SET HISTORY PANEL (slide up) -->
    {#if showSetHistory && completedSets.length > 0}
      <div class="absolute bottom-24 left-3 right-3 bg-black/90 backdrop-blur-sm rounded-xl p-3 max-h-48 overflow-y-auto pointer-events-auto">
        <div class="space-y-2">
          {#each completedSets as set}
            <div class="flex items-center justify-between text-sm py-2 border-b border-gray-800 last:border-0">
              <span class="text-gray-500">Set {set.setNumber}</span>
              <span class="font-mono text-gray-300">{set.reps.length} reps</span>
              <span class="font-mono text-orange-600">{set.avgPeakVelocity.toFixed(2)} m/s</span>
              <span class="text-[10px] text-gray-600 uppercase">{set.hand}</span>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  </div>
</div>
