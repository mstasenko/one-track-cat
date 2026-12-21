# Optional Avatar AI Precision Pack — Third-Party Model Notices

The optional Avatar AI Precision models are downloaded on first opt-in use and
run locally through OpenVINO without PyTorch.

- **Silero VAD** (`snakers4/silero-vad`, commit `066409f3d9db45a30d21dfcbf9147826ffdd7052`):
  MIT License. Used for 16 kHz voice activity detection on CPU.
- **Wav2Vec2-Base-960h** (`facebook/wav2vec2-base-960h`, ONNX FP16 export `Xenova/wav2vec2-base-960h` commit `a19f851b3d42865797e410752b4c570c871e4825`):
  Apache-2.0 License. Used for 20 ms frame-level viseme cues and word-timestamp decoding.
- **Wav2Vec2-Base-SUPERB-ER** (`superb/wav2vec2-base-superb-er`, ONNX FP16 export `onnx-community/wav2vec2-base-superb-er-ONNX` commit `e2191e9e8b692c19c7d96e2a1d789ab1df5b7259`):
  Apache-2.0 License. Used for optional voiced-window emotion priors blended with prosody.
- **CAM++** (3D-Speaker / ModelScope `speech_campplus_sv_zh_en_16k-common_advanced`,
  FP16 ONNX export [Luigi/campplus-zh-en-onnx](https://huggingface.co/Luigi/campplus-zh-en-onnx/tree/aa79cf9b8628a46ca362bf9bf7cde226a470a282)):
  [Apache-2.0 License](https://www.apache.org/licenses/LICENSE-2.0). Used for local main-speaker tracking.
- **MossFormer2_SE_48K** (`alibabasglab/MossFormer2_SE_48K`):
  Apache-2.0 License. Reused optionally in FP32 when already installed by OneTrackCat's voice pack.
