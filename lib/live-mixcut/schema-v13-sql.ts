/**
 * 实拍混剪 v13：人声响度测量缓存。
 *
 * 缓存键是音频内容指纹和实际取用区间。测不出或过短也落一行，
 * 让重排与重新渲染得到同一个“不调平”的结论，而不是反复测。
 */
export const LIVE_MIXCUT_SCHEMA_V13_SQL = `
CREATE TABLE live_mixcut_audio_loudness (
  contentFingerprint TEXT NOT NULL,
  sourceInUs INTEGER NOT NULL CHECK(sourceInUs >= 0),
  sourceOutUs INTEGER NOT NULL CHECK(sourceOutUs > sourceInUs),
  integratedLufs REAL,
  status TEXT NOT NULL CHECK(status IN ('measured', 'too_short', 'unmeasured')),
  measuredAt TEXT NOT NULL,
  PRIMARY KEY(contentFingerprint, sourceInUs, sourceOutUs)
);

CREATE INDEX idx_live_mixcut_audio_loudness_measured
  ON live_mixcut_audio_loudness(measuredAt);
`;
