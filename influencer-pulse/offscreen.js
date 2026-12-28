// Local alert chimes. The compressor keeps several simultaneous alerts bounded.
const PATTERNS = {
  SINGLE_ENTRY: [
    { hz: 587.33, at: 0, length: .32, level: .13 },
    { hz: 880.00, at: .12, length: .38, level: .14 },
  ],
  CONVERGENCE: [
    { hz: 523.25, at: 0, length: .30, level: .13 },
    { hz: 659.25, at: .11, length: .32, level: .14 },
    { hz: 783.99, at: .22, length: .35, level: .15 },
    { hz: 1046.50, at: .34, length: .55, level: .19 },
  ],
};

let context = null;
let output = null;

function audioOutput() {
  if (context && context.state !== "closed") return { context, output };
  context = new AudioContext();
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -18;
  compressor.knee.value = 8;
  compressor.ratio.value = 10;
  compressor.attack.value = .003;
  compressor.release.value = .2;
  output = context.createGain();
  output.gain.value = .72;
  output.connect(compressor).connect(context.destination);
  return { context, output };
}

function note(ctx, destination, { hz, at, length, level }) {
  const start = ctx.currentTime + .015 + at;
  const end = start + length;
  const envelope = ctx.createGain();
  envelope.gain.setValueAtTime(.0001, start);
  envelope.gain.linearRampToValueAtTime(level, start + .012);
  envelope.gain.exponentialRampToValueAtTime(.001, end);
  envelope.connect(destination);

  for (const [multiple, loudness] of [[1, 1], [2, .24]]) {
    const oscillator = ctx.createOscillator();
    const mix = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(hz * multiple, start);
    mix.gain.value = loudness;
    oscillator.connect(mix).connect(envelope);
    oscillator.start(start);
    oscillator.stop(end + .01);
  }
}

function play(kind) {
  const pattern = PATTERNS[kind];
  if (!pattern) return;
  const { context: ctx, output: destination } = audioOutput();
  if (ctx.state === "suspended") void ctx.resume().catch(() => {});
  for (const item of pattern) note(ctx, destination, item);
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "PULSE_SOUND") play(message.kind);
});
