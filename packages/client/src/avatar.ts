// VRM Avatar — loads a VRM model, handles expressions, idle animation, lip sync,
// and gestures using real .vrma animations via @pixiv/three-vrm-animation.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, type VRM } from "@pixiv/three-vrm";
import {
  VRMAnimationLoaderPlugin,
  createVRMAnimationClip,
  type VRMAnimation,
} from "@pixiv/three-vrm-animation";
import { WsClient, type ServerMessage } from "./ws.js";
import { playAudioChunk, getAmplitude, isPlaying } from "./audio.js";

// --- Three.js Scene Setup ---
const canvas = document.getElementById("avatar-canvas") as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setClearColor(0x000000, 0);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.1, 100);
camera.position.set(0, 1.35, 1.5);
camera.lookAt(0, 1.2, 0);

const ambient = new THREE.AmbientLight(0xffffff, 0.8);
scene.add(ambient);
const directional = new THREE.DirectionalLight(0xffffff, 1.0);
directional.position.set(1, 2, 1);
scene.add(directional);

window.addEventListener("resize", () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
});

// --- VRM + Animation Loading ---
let vrm: VRM | null = null;
let mixer: THREE.AnimationMixer | null = null;

// Raw VRMAnimation objects (VRM-independent, loaded once from .vrma files)
const rawAnimations: Map<string, VRMAnimation> = new Map();
// AnimationClips bound to the current VRM model
const animationClips: Map<string, THREE.AnimationClip> = new Map();

// .vrma files keyed by internal name
const ANIMATION_FILES: Record<string, string> = {
  angry: "/animations/Angry.vrma",
  blush: "/animations/Blush.vrma",
  clapping: "/animations/Clapping.vrma",
  goodbye: "/animations/Goodbye.vrma",
  jump: "/animations/Jump.vrma",
  lookaround: "/animations/LookAround.vrma",
  relax: "/animations/Relax.vrma",
  sad: "/animations/Sad.vrma",
  sleepy: "/animations/Sleepy.vrma",
  surprised: "/animations/Surprised.vrma",
  thinking: "/animations/Thinking.vrma",
};

// Map gesture names from server → animation clip name
const GESTURE_ANIM: Record<string, string> = {
  wave: "goodbye",
  think: "thinking",
  celebrate: "clapping",
  smug: "blush",
};

// Map emotion names → body animation clip name
const EMOTION_ANIM: Record<string, string> = {
  angry: "angry",
  happy: "jump",
  sad: "sad",
  relaxed: "relax",
  surprised: "surprised",
};

const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));
loader.register((parser) => new VRMAnimationLoaderPlugin(parser));

async function loadVRM(): Promise<void> {
  return new Promise((resolve, reject) => {
    loader.load(
      "/model.vrm",
      (gltf) => {
        vrm = gltf.userData.vrm as VRM;
        vrm.scene.rotation.y = Math.PI;
        scene.add(vrm.scene);
        vrm.lookAt!.target = camera;
        setRestPose(vrm);
        captureRestPose(vrm);

        // Create AnimationMixer
        mixer = new THREE.AnimationMixer(vrm.scene);

        // Convert raw VRMAnimations into clips for this VRM
        for (const [name, vrmAnim] of rawAnimations) {
          const clip = createVRMAnimationClip(vrmAnim, vrm);
          clip.name = name;
          animationClips.set(name, clip);
        }

        console.log(`[AVATAR] VRM loaded, ${animationClips.size} animation clips ready`);
        resolve();
      },
      undefined,
      reject
    );
  });
}

async function loadAllAnimations(): Promise<void> {
  const entries = Object.entries(ANIMATION_FILES);
  const promises = entries.map(
    ([name, url]) =>
      new Promise<void>((resolve) => {
        loader.load(
          url,
          (gltf) => {
            const vrmAnim = gltf.userData.vrmAnimations?.[0] as VRMAnimation | undefined;
            if (vrmAnim) {
              rawAnimations.set(name, vrmAnim);
            } else {
              console.warn(`[AVATAR] No VRMAnimation in ${url}`);
            }
            resolve();
          },
          undefined,
          (err) => {
            console.warn(`[AVATAR] Failed to load ${url}:`, err);
            resolve();
          }
        );
      })
  );
  await Promise.all(promises);
  console.log(`[AVATAR] Loaded ${rawAnimations.size} raw animations`);
}

// --- Rest Pose (arms down naturally) ---
function setRestPose(vrm: VRM): void {
  const h = vrm.humanoid;
  if (!h) return;

  const lua = h.getNormalizedBoneNode("leftUpperArm");
  if (lua) { lua.rotation.z = 1.15; lua.rotation.x = 0.1; }

  const rua = h.getNormalizedBoneNode("rightUpperArm");
  if (rua) { rua.rotation.z = -1.15; rua.rotation.x = 0.1; }

  const lla = h.getNormalizedBoneNode("leftLowerArm");
  if (lla) { lla.rotation.z = 0.15; lla.rotation.y = -0.2; }

  const rla = h.getNormalizedBoneNode("rightLowerArm");
  if (rla) { rla.rotation.z = -0.15; rla.rotation.y = 0.2; }
}

let restPose: Map<string, THREE.Euler> = new Map();

function captureRestPose(vrm: VRM): void {
  const bones = [
    "spine", "chest", "head", "neck", "hips",
    "leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm",
    "leftShoulder", "rightShoulder",
  ];
  for (const name of bones) {
    const bone = vrm.humanoid?.getNormalizedBoneNode(name as any);
    if (bone) restPose.set(name, bone.rotation.clone());
  }
}

function getRest(boneName: string): THREE.Euler {
  return restPose.get(boneName) ?? new THREE.Euler();
}

// --- Animation Playback (mixer-based) ---
let currentEmotionAction: THREE.AnimationAction | null = null;
let currentGestureAction: THREE.AnimationAction | null = null;
const CROSSFADE_DURATION = 0.3;

function playAnimationClip(
  name: string,
  opts: { loop?: boolean; onFinish?: () => void } = {}
): THREE.AnimationAction | null {
  if (!mixer) return null;
  const clip = animationClips.get(name);
  if (!clip) return null;

  const action = mixer.clipAction(clip);
  action.reset();
  action.setLoop(opts.loop ? THREE.LoopRepeat : THREE.LoopOnce, opts.loop ? Infinity : 1);
  action.clampWhenFinished = !opts.loop;
  action.fadeIn(CROSSFADE_DURATION);
  action.play();

  if (!opts.loop && opts.onFinish) {
    const handler = (e: { action: THREE.AnimationAction }) => {
      if (e.action === action) {
        mixer!.removeEventListener("finished", handler);
        opts.onFinish!();
      }
    };
    mixer.addEventListener("finished", handler);
  }

  return action;
}

function stopAction(action: THREE.AnimationAction | null): void {
  if (!action) return;
  action.fadeOut(CROSSFADE_DURATION);
  setTimeout(() => {
    action.stop();
  }, CROSSFADE_DURATION * 1000);
}

// --- Expression Controller ---
const EMOTIONS = ["happy", "angry", "sad", "relaxed", "surprised", "neutral"] as const;
type Emotion = (typeof EMOTIONS)[number];

let currentEmotion: Emotion = "neutral";
let targetEmotion: Emotion = "neutral";
let emotionWeight = 0;
let targetEmotionWeight = 0;

function setEmotion(emotion: string): void {
  if (!EMOTIONS.includes(emotion as Emotion)) return;

  if (emotion !== currentEmotion && emotion !== "neutral") {
    targetEmotion = emotion as Emotion;
    targetEmotionWeight = 0.8;

    // Play .vrma body animation for this emotion
    const animName = EMOTION_ANIM[emotion];
    if (animName && animationClips.has(animName)) {
      stopAction(currentEmotionAction);
      currentEmotionAction = playAnimationClip(animName, {
        loop: false,
        onFinish: () => { currentEmotionAction = null; },
      });
    }
  } else if (emotion === "neutral") {
    targetEmotionWeight = 0;
    stopAction(currentEmotionAction);
    currentEmotionAction = null;
  }
}

function updateExpressions(dt: number): void {
  if (!vrm) return;
  if (targetEmotion !== currentEmotion) {
    emotionWeight -= 5 * dt;
    if (emotionWeight <= 0) {
      emotionWeight = 0;
      vrm.expressionManager!.setValue(currentEmotion, 0);
      currentEmotion = targetEmotion;
    }
  } else {
    emotionWeight += (targetEmotionWeight - emotionWeight) * 5 * dt;
  }
  if (currentEmotion !== "neutral") {
    vrm.expressionManager!.setValue(currentEmotion, emotionWeight);
  }
}

// --- Auto Blink ---
let blinkTimer = 0;
let nextBlink = 3 + Math.random() * 3;
let blinkPhase = 0;
let blinkProgress = 0;

function updateBlink(dt: number): void {
  if (!vrm) return;
  if (blinkPhase === 0) {
    blinkTimer += dt;
    if (blinkTimer >= nextBlink) {
      blinkPhase = 1;
      blinkProgress = 0;
      blinkTimer = 0;
      nextBlink = 3 + Math.random() * 3;
    }
  } else if (blinkPhase === 1) {
    blinkProgress += dt / 0.15;
    if (blinkProgress >= 1) { blinkProgress = 1; blinkPhase = 2; }
    vrm.expressionManager!.setValue("blink", blinkProgress);
  } else if (blinkPhase === 2) {
    blinkProgress -= dt / 0.15;
    if (blinkProgress <= 0) { blinkProgress = 0; blinkPhase = 0; }
    vrm.expressionManager!.setValue("blink", blinkProgress);
  }
}

// --- Noise helper ---
let idleTime = 0;

function noise(t: number, seed: number): number {
  return (
    Math.sin(t * 0.7 + seed) * 0.4 +
    Math.sin(t * 1.3 + seed * 2.1) * 0.3 +
    Math.sin(t * 2.9 + seed * 0.7) * 0.2 +
    Math.sin(t * 4.7 + seed * 1.3) * 0.1
  );
}

// --- Idle Animation (procedural, reduced when .vrma playing) ---
function isAnimationActive(): boolean {
  return currentEmotionAction !== null || currentGestureAction !== null;
}

function updateIdle(dt: number): void {
  if (!vrm) return;
  idleTime += dt;

  // Reduce idle when a .vrma animation is driving bones
  const intensity = isAnimationActive() ? 0.15 : 1.0;

  const spine = vrm.humanoid?.getNormalizedBoneNode("spine");
  if (spine) {
    const r = getRest("spine");
    spine.rotation.x = r.x + Math.sin(idleTime * 1.2) * 0.006 * intensity;
    spine.rotation.z = r.z + noise(idleTime * 0.15, 10) * 0.003 * intensity;
  }

  const chest = vrm.humanoid?.getNormalizedBoneNode("chest");
  if (chest) {
    const r = getRest("chest");
    chest.rotation.x = r.x + Math.sin(idleTime * 1.2 + 0.5) * 0.004 * intensity;
  }

  const head = vrm.humanoid?.getNormalizedBoneNode("head");
  if (head) {
    const r = getRest("head");
    head.rotation.x = r.x + noise(idleTime * 0.4, 1) * 0.025 * intensity;
    head.rotation.y = r.y + noise(idleTime * 0.3, 2) * 0.035 * intensity;
    head.rotation.z = r.z + noise(idleTime * 0.2, 3) * 0.01 * intensity;
  }

  const neck = vrm.humanoid?.getNormalizedBoneNode("neck");
  if (neck) {
    const r = getRest("neck");
    neck.rotation.x = r.x + noise(idleTime * 0.25, 7) * 0.012 * intensity;
    neck.rotation.y = r.y + noise(idleTime * 0.2, 8) * 0.018 * intensity;
  }

  const hips = vrm.humanoid?.getNormalizedBoneNode("hips");
  if (hips) {
    const r = getRest("hips");
    hips.rotation.z = r.z + noise(idleTime * 0.12, 4) * 0.008 * intensity;
  }
}

// --- Speaking Body Motion (procedural) ---
let speakingIntensity = 0;

function updateSpeakingMotion(dt: number): void {
  if (!vrm) return;
  const target = isSpeaking ? 1 : 0;
  speakingIntensity += (target - speakingIntensity) * 4 * dt;
  if (speakingIntensity < 0.01) return;

  const scale = isAnimationActive() ? 0.25 : 1.0;
  const t = idleTime;
  const i = speakingIntensity * scale;

  const head = vrm.humanoid?.getNormalizedBoneNode("head");
  if (head) {
    head.rotation.x += Math.sin(t * 3.2) * 0.018 * i;
    head.rotation.y += Math.sin(t * 2.0) * 0.022 * i;
    head.rotation.z += Math.sin(t * 1.5) * 0.01 * i;
  }

  const spine = vrm.humanoid?.getNormalizedBoneNode("spine");
  if (spine) {
    spine.rotation.x += 0.012 * i;
  }
}

// --- Lip Sync ---
let mouthOpenness = 0;
let targetMouthOpenness = 0;
let isSpeaking = false;

export function setLipSyncValue(value: number): void {
  targetMouthOpenness = value;
}

export function setSpeaking(speaking: boolean): void {
  isSpeaking = speaking;
  if (!speaking) targetMouthOpenness = 0;
}

function updateLipSync(dt: number): void {
  if (!vrm) return;
  mouthOpenness += (targetMouthOpenness - mouthOpenness) * 15 * dt;
  if (isSpeaking) {
    vrm.expressionManager!.setValue("aa", mouthOpenness * 0.8);
    vrm.expressionManager!.setValue("oh", mouthOpenness * 0.3);
  } else {
    vrm.expressionManager!.setValue("aa", mouthOpenness);
    vrm.expressionManager!.setValue("oh", 0);
  }
}

// --- Gestures ---
// .vrma-based via mixer when available, procedural fallback otherwise

function playGesture(name: string): void {
  // Try .vrma animation first
  const animName = GESTURE_ANIM[name];
  if (animName && animationClips.has(animName)) {
    stopAction(currentGestureAction);
    currentGestureAction = playAnimationClip(animName, {
      loop: false,
      onFinish: () => { currentGestureAction = null; },
    });
    return;
  }

  // Fallback: procedural keyframes
  const keyframes = PROCEDURAL_GESTURES[name];
  if (keyframes) {
    activeProceduralGesture = { keyframes, index: 0, elapsed: 0 };
  }
}

// Procedural gesture fallback for gestures without .vrma
interface GestureKeyframe {
  bone: string;
  rotation: [number, number, number];
  duration: number;
}

const PROCEDURAL_GESTURES: Record<string, GestureKeyframe[]> = {
  nod: [
    { bone: "head", rotation: [0.15, 0, 0], duration: 250 },
    { bone: "head", rotation: [-0.03, 0, 0], duration: 200 },
    { bone: "head", rotation: [0.08, 0, 0], duration: 200 },
    { bone: "head", rotation: [0, 0, 0], duration: 250 },
  ],
  shrug: [
    { bone: "leftShoulder", rotation: [0, 0, 0.15], duration: 300 },
    { bone: "rightShoulder", rotation: [0, 0, -0.15], duration: 300 },
    { bone: "head", rotation: [0, 0, 0.04], duration: 300 },
    { bone: "leftShoulder", rotation: [0, 0, 0.15], duration: 600 },
    { bone: "rightShoulder", rotation: [0, 0, -0.15], duration: 600 },
    { bone: "leftShoulder", rotation: [0, 0, 0], duration: 400 },
    { bone: "rightShoulder", rotation: [0, 0, 0], duration: 400 },
    { bone: "head", rotation: [0, 0, 0], duration: 400 },
  ],
  facepalm: [
    { bone: "head", rotation: [0.12, 0, 0], duration: 400 },
    { bone: "spine", rotation: [0.03, 0, 0], duration: 400 },
    { bone: "head", rotation: [0.12, 0, 0], duration: 1200 },
    { bone: "head", rotation: [0, 0, 0], duration: 400 },
    { bone: "spine", rotation: [0, 0, 0], duration: 400 },
  ],
  lean_forward: [
    { bone: "spine", rotation: [0.06, 0, 0], duration: 400 },
    { bone: "head", rotation: [-0.04, 0, 0], duration: 300 },
    { bone: "spine", rotation: [0.06, 0, 0], duration: 1500 },
    { bone: "spine", rotation: [0, 0, 0], duration: 500 },
    { bone: "head", rotation: [0, 0, 0], duration: 400 },
  ],
  headtilt: [
    { bone: "head", rotation: [0, 0, 0.1], duration: 300 },
    { bone: "head", rotation: [0.04, 0, 0.1], duration: 1000 },
    { bone: "head", rotation: [0, 0, 0], duration: 400 },
  ],
  reject: [
    { bone: "head", rotation: [0, 0.12, 0], duration: 120 },
    { bone: "head", rotation: [0, -0.12, 0], duration: 120 },
    { bone: "head", rotation: [0, 0.08, 0], duration: 120 },
    { bone: "head", rotation: [0, -0.08, 0], duration: 120 },
    { bone: "head", rotation: [0, 0, 0], duration: 200 },
  ],
};

let activeProceduralGesture: { keyframes: GestureKeyframe[]; index: number; elapsed: number } | null = null;

function updateProceduralGesture(dt: number): void {
  if (!vrm || !activeProceduralGesture) return;

  activeProceduralGesture.elapsed += dt * 1000;

  const kf = activeProceduralGesture.keyframes[activeProceduralGesture.index];
  if (!kf) {
    activeProceduralGesture = null;
    return;
  }

  const t = Math.min(activeProceduralGesture.elapsed / kf.duration, 1);
  const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  const bone = vrm.humanoid?.getNormalizedBoneNode(kf.bone as any);
  if (bone) {
    const rest = getRest(kf.bone);
    bone.rotation.x += (kf.rotation[0] + rest.x - bone.rotation.x) * eased;
    bone.rotation.y += (kf.rotation[1] + rest.y - bone.rotation.y) * eased;
    bone.rotation.z += (kf.rotation[2] + rest.z - bone.rotation.z) * eased;
  }

  if (activeProceduralGesture.elapsed >= kf.duration) {
    activeProceduralGesture.index++;
    activeProceduralGesture.elapsed = 0;
    if (activeProceduralGesture.index >= activeProceduralGesture.keyframes.length) {
      activeProceduralGesture = null;
    }
  }
}

// --- WebSocket ---
const ws = new WsClient();

ws.onMessage((msg: ServerMessage) => {
  switch (msg.type) {
    case "speak":
      setEmotion(msg.emotion);
      if (msg.gesture) playGesture(msg.gesture);
      setSpeaking(true);
      break;
    case "audio":
      playAudioChunk(msg.samples, msg.sampleRate);
      setSpeaking(true);
      break;
    case "emotion":
      setEmotion(msg.value);
      break;
  }
});

// --- Render Loop ---
const clock = new THREE.Clock();

function animate(): void {
  requestAnimationFrame(animate);
  const dt = clock.getDelta();

  if (isPlaying()) {
    setLipSyncValue(getAmplitude());
    setSpeaking(true);
  } else if (isSpeaking) {
    setSpeaking(false);
  }

  if (vrm) {
    // 1. AnimationMixer — applies .vrma bone transforms
    if (mixer) mixer.update(dt);

    // 2. Procedural layers (idle breathing, speaking head bob)
    //    Intensity is reduced when a .vrma animation is active
    updateIdle(dt);
    updateSpeakingMotion(dt);
    updateProceduralGesture(dt);

    // 3. Expressions (facial, independent of bone animations)
    updateBlink(dt);
    updateExpressions(dt);
    updateLipSync(dt);

    // 4. VRM update (lookAt, spring bones, expression constraints)
    vrm.update(dt);
  }

  renderer.render(scene, camera);
}

// --- Init ---
async function init(): Promise<void> {
  // Load .vrma animations first (VRM-independent)
  await loadAllAnimations();

  try {
    // loadVRM creates AnimationClips from the raw animations
    await loadVRM();
    console.log("[AVATAR] Ready");
  } catch (err) {
    console.warn("[AVATAR] No VRM model found at /model.vrm — running without avatar");
  }
  animate();
}

init();
