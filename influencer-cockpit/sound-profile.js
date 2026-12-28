const NOTES = {
  QUALITY: [880, 1175, 1568],
  BALANCED: [698, 988],
  ACTIVE: [523, 659],
  TOP10_ANY: [784, 1175, 784],
  ANY2: [587, 740],
  TRACKER: [523, 659],
  BUY: [1047, 1319, 1568, 2093],
};

export function soundProfile(purpose, tier) {
  if (purpose === "execution") {
    return { notes: NOTES.BUY, oscillator: "square" };
  }
  if (purpose === "tracker") {
    return { notes: NOTES.TRACKER, oscillator: "triangle" };
  }
  return { notes: NOTES[tier] ?? NOTES.ANY2, oscillator: "triangle" };
}
