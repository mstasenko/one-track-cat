# Voice-pack model and adapter sources

Preserve upstream licenses, model cards, copyright notices and any NOTICE files
when distributing a pack. No original sample recordings are included in it.
Rights to a recording or a person's voice remain separate from model licenses.

- **Whisper large-v3-turbo (INT8)**: OpenAI's source/model release and the
  official OpenVINO INT8 conversion are MIT. Preserve the notice:
  https://github.com/openai/whisper/blob/main/LICENSE
  https://huggingface.co/OpenVINO/whisper-large-v3-turbo-int8-ov
  revision `b568445dd5dc8c695bde596f8acbb4694fd6ba64`.
- **Silero VAD**: Silero Team, MIT. Official fixed-shape OpenVINO model:
  https://github.com/snakers4/silero-vad/tree/066409f3d9db45a30d21dfcbf9147826ffdd7052
  `src/silero_vad/data/silero_vad_openvino_16k.onnx`.
- **Qwen3.5-4B INT8**: Qwen, Apache-2.0. Official OpenVINO artifact:
  https://huggingface.co/OpenVINO/Qwen3.5-4B-int8-ov
  revision `e4d8de7a25bc3007261c28785bc190c97cabd243`.
- **VoxCPM2**: OpenBMB, Apache-2.0.
  https://huggingface.co/openbmb/VoxCPM2
  revision `32279effe8c19989596f05d353d1447f51d9e915`.
  Source code: https://github.com/OpenBMB/VoxCPM
  commit `cce58a5b59303c9bd63d12f23afe6a49a4a80c59`.
- **MossFormer2 SE 48K**: Alibaba, Apache-2.0.
  https://huggingface.co/alibabasglab/MossFormer2_SE_48K
  revision `eff8c97925c8bec812af707814b3e5d777fd4503`.
  Converter architecture from https://github.com/modelscope/ClearerVoice-Studio
  commit `6b3774dc79c46ae8bed2a4fa5f706f0ac8c75c61`.
- **VoxCPM2 OpenVINO adapter**: OpenVINO notebooks fork (`voxcpm2-perf`), Apache-2.0.
  https://github.com/mstasenko/openvino_notebooks
  commit `c72ca9df0fe02414b9cc9ef3857bb1b3acc2fead`.
  Adapter SHA-256:
  `8dcaf5e9964f876921d24362fea2e2db7117a6facfcaa2c0082cc4600d2d243f`.

Runtime wheel dependencies retain their own distribution license files. The
development installer links an existing environment. The portable pack preserves
runtime distribution licenses and includes the model/adapter license notices.
