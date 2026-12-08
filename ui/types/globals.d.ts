// Ambient globals the client attaches to window at runtime (debug hooks,
// CDN-loaded audio lib, webkit-prefixed audio context).
interface Window {
  Tone?: any;
  webkitAudioContext?: typeof AudioContext;
  __voxelDebug?: () => any;
  __cloudDebug?: () => any;
  __forceBolt?: () => void;
}