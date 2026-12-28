import { soundProfile } from "./sound-profile.js";

chrome.runtime.onMessage.addListener((message) => {
  if (message.type !== "PLAY_SIGNAL") return;
  const context = new AudioContext();
  const profile = soundProfile(message.purpose, message.tier);
  const notes = profile.notes;
  const now = context.currentTime;
  notes.forEach((frequency, index) => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = profile.oscillator;
    oscillator.frequency.value = frequency;
    const start = now + index * 0.12;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.25, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.1);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.11);
  });
  setTimeout(() => context.close(), 1000);
});
