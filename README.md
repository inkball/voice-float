# 语音输入悬浮窗

常驻置顶的本地语音听写小胶囊：点一下录音，再点一下停止，本地 SenseVoice 把语音转成文字，白色文本框出现在胶囊下方，可以直接改、一键复制。

- **离线**：识别完全在本机完成，音频不出设备、不联网。
- **跨应用**：独立的桌面窗口，不是浏览器页面，切换标签页或应用都不会中断。
- **极简胶囊**：常态只有一个白色小胶囊，里面两颗蓝色按钮（录音 / 复制），没有说明文字和多余控件。
- **文本框自适应**：识别完成后出现白底文本框，高度随文字行数伸缩，没有滚动条。
- **纯色设计**：蓝白两色，不使用渐变和毛玻璃。

![图标](icon.png)

## 使用

1. 点蓝色录音键开始，再点一次停止。
2. 识别结果出现在胶囊下方的文本框里；可以直接编辑、选中复制。
3. 点复制键复制全部当前文本（包括你改过的内容）。
4. 删掉全部文字并让文本框失去焦点，窗口缩回小胶囊。
5. 没有可见的关闭按钮：右键任意位置有「保持置顶 / 清空文本 / 退出」，`Esc` 最小化，`Ctrl+Q` 退出。

单次录音上限 5 分钟，避免忘记停止。

## 环境要求

- Linux 桌面（X11，或 Wayland 下的 XWayland）。
- Node.js 18+ 与 npm。
- SenseVoiceSmall ONNX 模型 + Silero VAD（见下一节），不需要 GPU。

## 安装

```bash
git clone https://github.com/inkball/voice-float.git
cd voice-float
npm install
./launch.sh
```

也可以 `npm start`。首次启动会加载模型，胶囊里的录音键会短暂转圈，就绪后恢复。

## 模型

程序默认复用 DSH 语音插件已经下载好的模型：

```
~/.dsh/speech-to-text/sensevoice/models/
├── sensevoice-onnx/model.int8.onnx   # SenseVoiceSmall int8
├── sensevoice-onnx/tokens.txt
└── silero/silero_vad.onnx            # 静音切分
```

没有 DSH 的话，可以自己下载后按同样结构放好：

- SenseVoice：<https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models> 里的
  `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2`
- Silero VAD：同页的 `silero_vad.onnx`，或用 <https://github.com/snakers4/silero-vad> 的导出脚本

然后把 `models/` 目录放在任意位置，通过环境变量指过去：

| 变量 | 作用 |
| --- | --- |
| `VOICE_FLOAT_MODEL_DIR` | 模型根目录（默认 `~/.dsh/speech-to-text/sensevoice/models`） |
| `VOICE_FLOAT_MODEL` | 直接指定 ONNX 模型文件 |
| `VOICE_FLOAT_TOKENS` | 直接指定 tokens.txt |
| `VOICE_FLOAT_VAD` | 直接指定 silero_vad.onnx |

推理使用 `sherpa-onnx-node`（与 DSH 同版本 1.13.8），VAD 参数与 DSH 语音插件一致。

## 开机自启 / 应用菜单（可选）

仓库里的 `voice-float.desktop` 是模板，先把里面的 `/absolute/path/to/voice-float`
换成实际路径：

```bash
sed "s#/absolute/path/to/voice-float#$PWD#g" voice-float.desktop \
  > ~/.local/share/applications/voice-float.desktop

# 需要开机自启时再执行
mkdir -p ~/.config/autostart
cp ~/.local/share/applications/voice-float.desktop ~/.config/autostart/
```

## 结构

```
main.js                     Electron 主进程：无边框置顶窗口、剪贴板、识别 worker 调度
preload.js                  contextBridge 白名单 API
renderer/                   界面与录音（AudioWorklet，16 kHz 单声道 PCM）
worker/transcriber.js       独立线程加载模型并推理，避免卡住界面
lib/asr.js                  SenseVoice + Silero VAD 推理封装
scripts/test-asr.js         命令行验证：node scripts/test-asr.js 文件.wav zh
```

## 排查

- **录音键一直是 spinner**：模型文件不在默认位置。从终端运行 `./launch.sh` 看日志，或用 `VOICE_FLOAT_MODEL_DIR` 指到模型目录。
- **识别失败 / 没声音**：确认系统有可用的默认麦克风；首次录音若弹权限请允许。
- **窗口位置不对 / 被平铺**：窗口类型已设为 toolbar 并显式定位，Krohnkite 等平铺脚本一般不会接管。
- **只读调试**：`VOICE_FLOAT_DEBUG=1` 会开 DevTools 调试端口 9333。

## 说明

这是独立小工具，不改 DSH 本体，也不读写 DSH 配置，只读取模型文件。

## License

MIT
