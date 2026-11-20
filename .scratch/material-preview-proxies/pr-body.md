## Summary

预览代理从「受控缓存」搬到原片旁的 `proxy/` 子目录，并让保存人工有效片段不再读原片。

```text
导入完成
  ├─ 本批次首次？→ 预览代理窗口（开启 720p H.264 / 暂时跳过）
  └─ 批次开关 enabled
       └─ 后台队列（串行；点开的素材插到队首，不打断正在生成的一条）
            ├─ 直放判定：H.264 + yuv420p + MP4/WebM + 长边≤1280 且短边≤720
            ├─ 编码 → <原片目录>/proxy/<原名>_proxy.mp4（.part → 探测 → 原子改名）
            └─ 时间轴缩略图 ×8 → 受控缓存（与代理开关解耦）

打开片段
  ├─ 有已登记代理 → 用代理播放（原片离线仍可拖动、定点、保存）
  └─ 保存 → 只读已登记的原片时长
       ✗ 打开/探测原片  ✗ SHA-256  ✗ FFprobe/FFmpeg
```

```diff
 lib/live-mixcut/
 ├── formula/
 │   ├── asset-ranges.ts        # 保存改用登记时长，不再核验原片
 │   ├── material-details.ts    # 同上；一次提交仍然原子
 │   └── material-view.ts       # 暴露 mediaDurationUs；可按 assetId 只算一条
+├── preview-proxy/
+│   ├── store.ts               # 登记、命名、排除、状态视图
+│   ├── generate.ts            # 编码 + 缩略图，先 .part 后原子改名
+│   └── queue.ts               # 串行队列、优先处理、跨批次去重
+└── schema-v22-sql.ts          # 批次开关 / 逐条代理 / 缩略图

 app/api/live-mixcut/
+├── assets/[assetId]/filmstrip/route.ts          # 只读预生成缩略图
+└── batches/[id]/formula/preview-proxies/route.ts # 开关 / 单条生成 / 优先 / 重试
```

## Evidence

- **Before:** 保存人工片段每次读两遍原片算 SHA-256；本机约 10 秒、66 MiB 的 4K HEVC 素材，保存服务单独约 0.4–0.7 秒，与抽帧并行时约 3.1 秒。代理只写受控缓存，拖动到新位置会逐点取帧。
  **After:** 空闲保存 22 ms / 打开首字节 5 ms；后台仍在编码其他 4K 素材时保存 28 ms / 首字节 3 ms。保存期间原片读取 0 次、`ffmpegProcesses` 增加 0 个，响应只携带本次素材。

  ```text
  PASS live-mixcut-preview-proxy.test.ts            53s
  PASS live-mixcut-preview-proxy-performance.test.ts 24s
  PASS live-mixcut-ranges-rotation.test.ts          12s
  PASS live-mixcut-material-details.test.ts         15s
  PASS live-mixcut-material-readback.test.ts         7s
  PASS live-mixcut-manual-range-override.test.ts     6s
  PASS live-mixcut-material-view.test.ts             6s
  PASS live-mixcut-migration-compatibility.test.ts  11s
  PASS live-mixcut-generation-material-snapshot.test.ts 23s
  PASS live-mixcut-linked-preview-verification.test.ts 18s
  PASS live-mixcut-material-frame.test.ts            3s
  PASS live-mixcut-video-upload.test.ts              0s
  12/12 通过
  ```

  ```text
  preview proxy browser: first-run prompt, skip/enable, per-item status,
    filmstrip reuse, offline proxy save passed
  material range browser: readiness panel, filmstrip, held-drag frames,
    selection playback stop, saved readback passed
  ```

  截图见 `outputs/verification/preview-proxies/`：首次导入跳过、逐条就绪、原片离线用代理定点。

## Merge Danger

**Door:** two-way

Schema v22 只新增表；代理是派生文件，回滚后删掉 `proxy/` 目录即可。但有三处需要在合并前确认：

- 保存人工片段不再核验原片内容，只信登记时长——这是 ADR-0007 的显式修订，不是回归；原片内容核验仍留在导入与重新链接。
- 工作台开始往用户素材目录写 `proxy/` 子目录。目录只读或空间不足时该条失败并给出原因，队列继续；`proxy/` 与 `*_proxy*.mp4` 在重新扫描时被排除。
- 旧版受控缓存里的代理不迁移，升级后按批次开关重新准备。

**Blast Radius:** material

影响预览、人工片段保存、导入扫描与桌面文件夹选择四条路径。另有两个与本 PR 无关的既有测试失败（Windows 符号链接 `EPERM`、进程生命周期时序竞态），以及基线提交就已失败的 `live-mixcut-import.playwright`，均未改动。
