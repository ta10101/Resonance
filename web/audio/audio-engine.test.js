import assert from "node:assert/strict";
import test from "node:test";
import { createAudioController, PRESET_HZ, RETUNE_CENTS } from "./audio-engine.js";

class FakeParam {
  constructor(value = 0) {
    this.value = value;
    this.events = [];
  }

  setValueAtTime(value, time) {
    this.events.push(["set", value, time]);
    this.value = value;
  }

  linearRampToValueAtTime(value, time) {
    this.events.push(["linear", value, time]);
    this.value = value;
  }

  cancelScheduledValues(time) {
    this.events.push(["cancel", time]);
  }
}

class FakeNode {
  constructor() {
    this.connections = [];
    this.disconnected = false;
    this.listeners = new Map();
  }

  connect(node) {
    this.connections.push(node);
    return node;
  }

  disconnect() {
    this.disconnected = true;
  }

  addEventListener(name, callback) {
    this.listeners.set(name, callback);
  }
}

class FakeAudioContext {
  constructor() {
    this.currentTime = 1;
    this.state = "suspended";
    this.destination = new FakeNode();
    this.audioWorklet = {};
    this.oscillators = [];
    this.gains = [];
    this.panners = [];
    this.mediaSources = [];
  }

  createGain() {
    const node = new FakeNode();
    node.gain = new FakeParam(1);
    this.gains.push(node);
    return node;
  }

  createOscillator() {
    const node = new FakeNode();
    node.frequency = new FakeParam();
    node.start = (time) => { node.startedAt = time; };
    node.stop = (time) => { node.stoppedAt = time; };
    this.oscillators.push(node);
    return node;
  }

  createStereoPanner() {
    const node = new FakeNode();
    node.pan = new FakeParam();
    this.panners.push(node);
    return node;
  }

  createMediaElementSource(element) {
    const node = new FakeNode();
    node.element = element;
    this.mediaSources.push(node);
    return node;
  }

  async resume() {
    this.state = "running";
  }

  async close() {
    this.state = "closed";
  }
}

function controllerFixture() {
  const context = new FakeAudioContext();
  return {
    context,
    controller: createAudioController({ audioContextFactory: () => context }),
  };
}

function mediaElementFixture({ playbackRate = 1, paused = true, preservesPitch = true } = {}) {
  const listeners = new Map();
  return {
    playbackRate,
    paused,
    preservesPitch,
    ended: false,
    addEventListener(name, callback) {
      listeners.set(name, callback);
    },
    removeEventListener(name, callback) {
      if (listeners.get(name) === callback) listeners.delete(name);
    },
    dispatch(name) {
      listeners.get(name)?.();
    },
  };
}

test("synthesizes the requested preset frequency locally", async () => {
  const { context, controller } = controllerFixture();
  assert.deepEqual(PRESET_HZ, [432, 528, 639, 741]);
  await controller.playTone({ hz: 432, fadeInSec: 0.2 });
  assert.equal(context.oscillators.length, 1);
  assert.equal(context.oscillators[0].frequency.events[0][1], 432);
  assert.equal(context.state, "running");
  await controller.dispose();
});

test("binaural offset creates left/right carriers around the requested Hz", async () => {
  const { context, controller } = controllerFixture();
  await controller.playTone({ hz: 528, binauralOffsetHz: 4 });
  assert.deepEqual(context.oscillators.map((oscillator) => oscillator.frequency.events[0][1]), [526, 530]);
  assert.deepEqual(context.panners.map((panner) => panner.pan.events[0][1]), [-1, 1]);
  await controller.dispose();
});

test("rejects unsafe frequencies and invalid timing values", async () => {
  const { controller } = controllerFixture();
  await assert.rejects(controller.playTone({ hz: 0 }), RangeError);
  await assert.rejects(controller.playTone({ hz: 440, fadeInSec: -1 }), RangeError);
  await controller.dispose();
});

test("stop ramps gain to silence and stops active oscillators", async () => {
  const { context, controller } = controllerFixture();
  await controller.playTone({ hz: 639 });
  controller.stop({ fadeOutSec: 0.4 });
  const envelopeEvents = context.gains[1].gain.events;
  assert.deepEqual(envelopeEvents.at(-1), ["linear", 0, 1.4]);
  assert.equal(context.oscillators[0].stoppedAt, 1.4);
  await controller.dispose();
});

test("master volume changes are ramped and constrained", async () => {
  const { context, controller } = controllerFixture();
  controller.setMasterGain(0.5, 0.25);
  assert.deepEqual(context.gains[0].gain.events.at(-1), ["linear", 0.5, 1.25]);
  assert.throws(() => controller.setMasterGain(1.1), RangeError);
  await controller.dispose();
});

test("BYO track retuner defaults to -31.77 cents and restores its rate", async () => {
  const { context, controller } = controllerFixture();
  const element = { playbackRate: 1 };
  const track = controller.retuneTrack(element);
  assert.equal(RETUNE_CENTS, -31.77);
  assert.ok(Math.abs(element.playbackRate - 432 / 440) < 0.00001);
  assert.equal(context.mediaSources.length, 1);
  track.restore();
  assert.equal(element.playbackRate, 1);
  await controller.dispose();
});

test("tone layer follows local track playback and fades on pause", async () => {
  const { context, controller } = controllerFixture();
  const element = mediaElementFixture();
  const effect = await controller.addToneLayer(element, 528);
  const oscillator = context.oscillators[0];
  const toneGain = context.gains[1];

  assert.equal(oscillator.frequency.events[0][1], 528);
  element.dispatch("play");
  assert.equal(toneGain.gain.events.at(-1)[1], 0.05);
  element.dispatch("pause");
  assert.equal(toneGain.gain.events.at(-1)[1], 0);

  effect.restore();
  assert.equal(oscillator.stoppedAt, context.currentTime + 0.25);
  await controller.dispose();
});

test("pitch shift targets an A4 reference without changing track tempo", async () => {
  const context = new FakeAudioContext();
  let processor;
  let registeredUrl;
  class FakeSoundTouchNode extends FakeNode {
    constructor() {
      super();
      this.pitch = new FakeParam(1);
      this.playbackRate = new FakeParam(1);
      processor = this;
    }

    static async register(_context, url) {
      registeredUrl = url;
    }
  }
  const element = mediaElementFixture({ playbackRate: 1.25 });
  const pitchController = createAudioController({
    audioContextFactory: () => context,
    soundTouchLoader: async () => ({
      SoundTouchNode: FakeSoundTouchNode,
      processorUrl: "/soundtouch-processor.js",
    }),
  });

  const effect = await pitchController.pitchShiftTrack(element, 528);
  assert.equal(processor.pitch.value, 1.2);
  assert.equal(processor.playbackRate.value, 1.25);
  assert.equal(element.playbackRate, 1.25);
  assert.equal(element.preservesPitch, false);
  assert.equal(registeredUrl, "/soundtouch-processor.js");

  effect.restore();
  assert.equal(element.preservesPitch, true);
  assert.equal(context.mediaSources[0].connections.at(-1), context.gains[0]);
  await pitchController.dispose();
});
