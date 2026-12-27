"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const { PassThrough } = require("node:stream");
const { UBoxLiveStreamManager, UBoxLiveStreamSession } = require("../ubox-live-stream");
const { detectStreamFormat } = require("../video-codec");

const nal = (...bytes) => Buffer.from([0, 0, 0, 1, ...bytes, 0x80, 0x11, 0x22, 0x33]);

const H264 = { sps: nal(0x67, 0x64, 0x00, 0x16), pps: nal(0x68, 0xee), keyframe: nal(0x65, 0x88), inter: nal(0x41, 0x9a) };
const HEVC = { vps: nal(0x40, 0x01), sps: nal(0x42, 0x01), pps: nal(0x44, 0x01), keyframe: nal(0x26, 0x01), inter: nal(0x02, 0x01) };

const GROUPS = {
  "H.264, headers in the keyframe": [Buffer.concat([H264.sps, H264.pps, H264.keyframe]), H264.inter],
  "H.264, headers sent separately": [H264.sps, H264.pps, H264.keyframe, H264.inter],
  "HEVC, headers in the keyframe": [Buffer.concat([HEVC.vps, HEVC.sps, HEVC.pps, HEVC.keyframe]), HEVC.inter],
  "HEVC, headers sent separately": [HEVC.vps, HEVC.sps, HEVC.pps, HEVC.keyframe, HEVC.inter],
};

// A session that is never started, so nothing is sent to a camera.
function createSession(t) {
  const manager = new UBoxLiveStreamManager({ dumpDir: os.tmpdir(), enableSessionLogs: false, enableDumpFiles: false });
  const session = new UBoxLiveStreamSession({ identity: { uid: "TEST", streamIndex: 0 }, manager, dumpFile: null, options: {} });
  t.after(() => session.socket.close());
  return session;
}

function joinStream(session, options) {
  const res = new PassThrough();
  res.writeHead = (status, headers) => {
    res.headers = headers;
  };
  session.addH264Client(res, "primary", options);
  return res;
}

test("a frame that fits both formats does not decide the format", () => {
  assert.equal(detectStreamFormat(HEVC.inter), null);
  assert.equal(detectStreamFormat(H264.inter), null);
});

test("parameter sets and keyframes decide the format", () => {
  for (const frame of [H264.sps, H264.pps, H264.keyframe]) assert.equal(detectStreamFormat(frame), "h264");
  for (const frame of [HEVC.vps, HEVC.sps, HEVC.pps, HEVC.keyframe]) assert.equal(detectStreamFormat(frame), "hevc");
});

for (const [name, group] of Object.entries(GROUPS)) {
  test(`a stream joined between keyframes starts at the first keyframe group (${name})`, (t) => {
    const session = createSession(t);
    const viewer = joinStream(session, { raw: true });
    const inter = group.at(-1);

    session.processVideoPayload(inter);
    session.processVideoPayload(inter);
    assert.equal(viewer.read(), null);

    group.forEach((frame) => session.processVideoPayload(frame));
    assert.deepEqual(viewer.read(), Buffer.concat(group));
    assert.equal(session.streamFormat, name.startsWith("HEVC") ? "hevc" : "h264");
  });

  test(`a late viewer gets only the latest keyframe group (${name})`, (t) => {
    const session = createSession(t);
    for (let i = 0; i < 3; i += 1) group.forEach((frame) => session.processVideoPayload(frame));
    assert.deepEqual(joinStream(session, { raw: true }).read(), Buffer.concat(group));
  });
}

test("viewers that do not ask for raw still get length-prefixed frames", (t) => {
  const session = createSession(t);
  const [keyframe] = GROUPS["H.264, headers in the keyframe"];
  session.processVideoPayload(keyframe);

  const viewer = joinStream(session);
  assert.equal(viewer.headers["x-stream-format"], "uint32be-length-prefixed-annexb-h264");
  const sent = viewer.read();
  assert.equal(sent.readUInt32BE(0), keyframe.length);
  assert.deepEqual(sent.subarray(4), keyframe);
});
