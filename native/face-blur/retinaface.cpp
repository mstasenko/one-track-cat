#include "retinaface.hpp"
#include "anchors.hpp"
#include "resize_bgr.hpp"

#include <openvino/openvino.hpp>
#include <openvino/runtime/intel_gpu/properties.hpp>

#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>
#ifdef __unix__
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace otc::face {

namespace {

constexpr int modelSize = faceModelSize;
// Small-face detail sees the frame 1.25 times larger, as the 512 px tiles it replaced did at 640: at 1.0 the scores
// of 16 to 24 px faces fall towards the default threshold (0.977).
constexpr double frameScale = 1.25;

std::string lower(std::string text) {
  std::transform(text.begin(), text.end(), text.begin(), [](unsigned char character) {
    return static_cast<char>(std::tolower(character));
  });
  return text;
}

bool discreteGpuName(const std::string& fullName) {
  const std::string name = lower(fullName);
  return name.find("arc") != std::string::npos || name.find("dg1") != std::string::npos ||
         name.find("dg2") != std::string::npos || name.find("discrete") != std::string::npos ||
         name.find("flex") != std::string::npos;
}

std::vector<Detection> decodeDetections(
    ov::Tensor& bboxTensor,
    ov::Tensor& scoreTensor,
    const std::vector<Anchor>& anchors,
    int width,
    int height,
    float scoreThreshold) {
  if (bboxTensor.get_element_type() != ov::element::f32 || scoreTensor.get_element_type() != ov::element::f32 ||
      bboxTensor.get_size() < anchors.size() * 4U || scoreTensor.get_size() < anchors.size() * 2U) {
    throw std::runtime_error("RetinaFace outputs have an unexpected type or shape");
  }
  return otc::face::decodeDetections(bboxTensor.data<float>(), scoreTensor.data<float>(), anchors, width, height,
                                     scoreThreshold);
}

ov::Output<const ov::Node> findOutput(const std::vector<ov::Output<const ov::Node>>& outputs,
                                       const std::string& suffix) {
  for (const auto& output : outputs) {
    for (const auto& name : output.get_names()) {
      if (name == suffix || name.find(suffix) != std::string::npos) return output;
    }
  }
  throw std::runtime_error("RetinaFace model is missing output " + suffix);
}

void requireOutputShape(const ov::Output<const ov::Node>& output,
                        std::size_t anchorCount,
                        std::size_t channels,
                        const char* label) {
  const ov::Shape shape = output.get_shape();
  if (shape.size() != 3U || shape[0] != 1U || shape[1] != anchorCount || shape[2] != channels) {
    throw std::runtime_error(std::string("RetinaFace output has unexpected shape: ") + label);
  }
}

#ifdef __unix__
bool ensurePrivateCacheDir(const std::filesystem::path& dir, uid_t expectedUid, mode_t forbiddenMask) {
  struct stat info {};
  if (::lstat(dir.c_str(), &info) != 0) {
    if (errno != ENOENT) return false;
    if (::mkdir(dir.c_str(), 0700) != 0 && errno != EEXIST) return false;
    if (::lstat(dir.c_str(), &info) != 0) return false;
  }
  return S_ISDIR(info.st_mode) && info.st_uid == expectedUid && (info.st_mode & forbiddenMask) == 0;
}
#endif

std::filesystem::path privateModelCacheDir(const std::filesystem::path& modelXml) {
#ifdef __unix__
  try {
    const uid_t euid = ::geteuid();
    if (euid == 0) {
      struct stat varCache {};
      if (::lstat("/var/cache", &varCache) != 0 || !S_ISDIR(varCache.st_mode)) return {};
      const std::filesystem::path appDir = "/var/cache/one-track-cat";
      const std::filesystem::path ovDir = appDir / "ov-cache";
      const std::filesystem::path faceDir = ovDir / "face";
      if (!ensurePrivateCacheDir(appDir, 0, 0077) ||
          !ensurePrivateCacheDir(ovDir, 0, 0077) ||
          !ensurePrivateCacheDir(faceDir, 0, 0077)) {
        return {};
      }
      return faceDir;
    }
    const std::filesystem::path parent = modelXml.parent_path();
    if (parent.empty() || std::filesystem::is_symlink(parent) || !std::filesystem::is_directory(parent)) {
      return {};
    }
    const std::filesystem::path cache = parent / "ov-cache";
    if (!ensurePrivateCacheDir(cache, euid, 0022)) return {};
    return cache;
  } catch (...) {
    return {};
  }
#else
  (void)modelXml;
  return {};
#endif
}

// Without a model, modelXml is compiled as stored, so a cached blob loads without reading the IR again.
ov::CompiledModel compileModel(ov::Core& core,
                               const std::filesystem::path& modelXml,
                               const std::string& device,
                               const std::shared_ptr<ov::Model>& model = nullptr) {
  ov::AnyMap properties{ov::num_streams(1)};
  if (device == "CPU") {
    properties.insert(ov::inference_num_threads(4));
  } else {
    properties.insert(ov::intel_gpu::hint::queue_throttle(
        ov::intel_gpu::hint::ThrottleLevel::LOW));
  }
  const std::filesystem::path cacheDir = device == "CPU" ? std::filesystem::path{} : privateModelCacheDir(modelXml);
  if (!cacheDir.empty()) {
    ov::AnyMap cached = properties;
    cached.insert(ov::cache_dir(cacheDir.string()));
    try {
      return model ? core.compile_model(model, device, cached) : core.compile_model(modelXml.string(), device, cached);
    } catch (const ov::Exception&) {
      // Retry without persistent blob cache on cache corruption/permission errors.
    }
  }
  return core.compile_model(model ? model : core.read_model(modelXml.string()), device, properties);
}

int roundUp32(double side) { return static_cast<int>(std::ceil(side / 32.0)) * 32; }

// The model reshaped to the padded frame scaled by frameScale (as tiles were) and fed the frame's RGB24 bytes as they
// are: the device converts them to the BGR floats the IR expects and resizes, so no CPU resize or channel split runs.
// One cached blob per canvas size.
ov::CompiledModel compileFrameModel(ov::Core& core,
                                    const std::filesystem::path& modelXml,
                                    const std::string& device,
                                    int width,
                                    int height,
                                    int modelWidth,
                                    int modelHeight) {
  std::shared_ptr<ov::Model> model = core.read_model(modelXml.string());
  model->reshape(ov::PartialShape{1, 3, modelHeight, modelWidth});
  ov::preprocess::PrePostProcessor preprocess(model);
  preprocess.input().tensor().set_element_type(ov::element::u8).set_layout("NHWC").set_color_format(
      ov::preprocess::ColorFormat::RGB).set_spatial_static_shape(height, width);
  preprocess.input().preprocess().convert_element_type(ov::element::f32).convert_color(ov::preprocess::ColorFormat::BGR);
  if (modelWidth != width || modelHeight != height) {
    preprocess.input().preprocess().resize(ov::preprocess::ResizeAlgorithm::RESIZE_LINEAR);
  }
  preprocess.input().model().set_layout("NCHW");
  return compileModel(core, modelXml, device, preprocess.build());
}

// Copies the frame into the padded input. Padding is the model's mean colour, which the IR's mean subtraction turns
// into zeros, as the convolutions' own padding.
void copyPaddedFrame(const std::vector<std::uint8_t>& rgb, int width, int height, ov::Tensor& input, int paddedWidth,
                     int paddedHeight) {
  constexpr std::array<std::uint8_t, 3> meanRgb{123U, 117U, 104U};
  const std::size_t rowBytes = static_cast<std::size_t>(width) * 3U;
  const std::size_t paddedRowBytes = static_cast<std::size_t>(paddedWidth) * 3U;
  std::uint8_t* destination = input.data<std::uint8_t>();
  for (int y = 0; y < paddedHeight; ++y) {
    std::uint8_t* row = destination + static_cast<std::size_t>(y) * paddedRowBytes;
    const std::size_t copied = y < height ? rowBytes : 0U;
    if (copied != 0U) std::copy_n(rgb.data() + static_cast<std::size_t>(y) * rowBytes, copied, row);
    for (std::size_t offset = copied; offset < paddedRowBytes; offset += 3U) std::copy_n(meanRgb.data(), 3U, row + offset);
  }
}

}  // namespace

class RetinaFaceDetector::Impl {
 public:
  Impl(const std::filesystem::path& modelXml, const std::string& device)
      : modelXml(modelXml), core(), compiled(compileModel(core, modelXml, device)),
        anchors(retinaFaceAnchors(modelSize, modelSize)), deviceName(device) {
    requests[0] = compiled.create_infer_request();
    if (compiled.inputs().size() != 1U) throw std::runtime_error("RetinaFace model must have one input");
    const auto inputShape = compiled.input().get_shape();
    if (inputShape.size() != 4U || inputShape[0] != 1U || inputShape[1] != 3U ||
        inputShape[2] != modelSize || inputShape[3] != modelSize) {
      throw std::runtime_error("RetinaFace model input must be 1x3x640x640");
    }
    if (compiled.input().get_element_type() != ov::element::f32) {
      throw std::runtime_error("RetinaFace model input must use f32");
    }
    inputTensors[0] = requests[0].get_input_tensor();
    if (deviceName.rfind("GPU", 0U) == 0U) {
      requests[1] = compiled.create_infer_request();
      inputTensors[1] = requests[1].get_input_tensor();
    }
    bboxOutput = findOutput(compiled.outputs(), "face_rpn_bbox_pred");
    scoreOutput = findOutput(compiled.outputs(), "face_rpn_cls_prob");
    const ov::Output<const ov::Node> landmarkOutput = findOutput(compiled.outputs(), "face_rpn_landmark_pred");
    requireOutputShape(bboxOutput, anchors.size(), 4U, "face_rpn_bbox_pred");
    requireOutputShape(scoreOutput, anchors.size(), 2U, "face_rpn_cls_prob");
    requireOutputShape(landmarkOutput, anchors.size(), 10U, "face_rpn_landmark_pred");
  }

  ~Impl() noexcept {
    for (std::size_t slot = 0U; slot < 2U; ++slot) {
      if (asyncInFlight[slot]) {
        try { requests[slot].wait(); } catch (...) {}
        asyncInFlight[slot] = false;
      }
    }
  }

  void drainAsyncSlots() noexcept {
    for (std::size_t slot = 0U; slot < 2U; ++slot) {
      if (asyncInFlight[slot]) {
        try { requests[slot].wait(); } catch (...) {}
        asyncInFlight[slot] = false;
      }
    }
  }

  // Detail mode's pass over the whole frame at frameScale, compiled on the first detail frame of a canvas size.
  struct FramePass {
    int width = 0;
    int height = 0;
    ov::CompiledModel compiled;
    ov::InferRequest request;
    std::vector<Anchor> anchors;
    ov::Output<const ov::Node> bboxOutput;
    ov::Output<const ov::Node> scoreOutput;
  };

  FramePass& framePass(int frameWidth, int frameHeight) {
    const int width = roundUp32(frameWidth);
    const int height = roundUp32(frameHeight);
    if (frame.width != width || frame.height != height) {
      constexpr double kMaxFramePassPixels = 4800.0 * 2720.0;
      const double area = static_cast<double>(width) * static_cast<double>(height);
      const double scale = area > 0.0
          ? std::min(static_cast<double>(frameScale), std::sqrt(kMaxFramePassPixels / area))
          : static_cast<double>(frameScale);
      const int modelWidth = std::max(32, roundUp32(width * scale));
      const int modelHeight = std::max(32, roundUp32(height * scale));
      // Anchors of the model input, normalised, so the decode maps them straight onto the padded frame.
      FramePass pass{width, height, compileFrameModel(core, modelXml, deviceName, width, height, modelWidth, modelHeight),
                     {}, retinaFaceAnchors(modelWidth, modelHeight), {}, {}};
      pass.request = pass.compiled.create_infer_request();
      pass.bboxOutput = findOutput(pass.compiled.outputs(), "face_rpn_bbox_pred");
      pass.scoreOutput = findOutput(pass.compiled.outputs(), "face_rpn_cls_prob");
      requireOutputShape(pass.bboxOutput, pass.anchors.size(), 4U, "face_rpn_bbox_pred");
      requireOutputShape(pass.scoreOutput, pass.anchors.size(), 2U, "face_rpn_cls_prob");
      frame = std::move(pass);
    }
    return frame;
  }

  std::filesystem::path modelXml;
  ov::Core core;
  ov::CompiledModel compiled;
  std::array<ov::InferRequest, 2> requests;
  std::vector<Anchor> anchors;
  std::string deviceName;
  std::array<ov::Tensor, 2> inputTensors;
  ov::Output<const ov::Node> bboxOutput;
  ov::Output<const ov::Node> scoreOutput;
  std::array<bool, 2> asyncInFlight{false, false};
  std::size_t nextSingleSlot = 0U;
  FramePass frame;
};

std::vector<std::string> openVinoDeviceCandidates(const std::string& requested) {
  if (requested == "CPU") return {"CPU"};
  if (requested != "AUTO") throw std::runtime_error("--device must be CPU or AUTO");
  ov::Core core;
  std::vector<std::string> discrete;
  std::vector<std::string> integrated;
  std::vector<std::string> available;
  try {
    available = core.get_available_devices();
  } catch (const ov::Exception&) {
    return {"CPU"};
  }
  for (const std::string& device : available) {
    if (device.rfind("GPU", 0U) != 0U) continue;
    std::string name;
    bool hasDeviceType = false;
    bool isDiscrete = false;
    try {
      name = core.get_property(device, ov::device::full_name);
    } catch (const ov::Exception&) {
      name = device;
    }
    if (lower(name).rfind("intel", 0U) != 0U) continue;
    try {
      isDiscrete = core.get_property(device, ov::device::type) == ov::device::Type::DISCRETE;
      hasDeviceType = true;
    } catch (const ov::Exception&) {
      hasDeviceType = false;
    }
    (hasDeviceType ? (isDiscrete ? discrete : integrated) : (discreteGpuName(name) ? discrete : integrated)).push_back(device);
  }
  std::vector<std::string> result;
  result.insert(result.end(), discrete.begin(), discrete.end());
  result.insert(result.end(), integrated.begin(), integrated.end());
  result.push_back("CPU");
  return result;
}

std::string openVinoDeviceHardwareLabel(const std::string& device) {
  if (device == "CPU") return "CPU";
  try {
    ov::Core core;
    const ov::device::Type type = core.get_property(device, ov::device::type);
    if (type == ov::device::Type::DISCRETE) return "dGPU";
    if (type == ov::device::Type::INTEGRATED) return "iGPU";
  } catch (const ov::Exception&) {
    // The device id is still reported; without DEVICE_TYPE it is not safe to guess.
  }
  return {};
}

RetinaFaceDetector::RetinaFaceDetector(const std::filesystem::path& modelXml, const std::string& device)
    : impl_(std::make_shared<Impl>(modelXml, device)) {}

bool RetinaFaceDetector::supportsAsyncSingleFrame() const noexcept {
  return impl_->deviceName.rfind("GPU", 0U) == 0U;
}

std::size_t RetinaFaceDetector::submitSingleFrame(const std::vector<std::uint8_t>& rgb, int width, int height) {
  if (!supportsAsyncSingleFrame()) throw std::runtime_error("async single-frame inference requires GPU");
  if (width <= 0 || height <= 0 || rgb.size() != static_cast<std::size_t>(width) *
                                                     static_cast<std::size_t>(height) * 3U) {
    throw std::runtime_error("invalid frame dimensions");
  }
  const std::size_t slot = impl_->nextSingleSlot;
  if (impl_->asyncInFlight[slot]) throw std::runtime_error("async single-frame slot already in use");
  resizeBgr(rgb, width, height, impl_->inputTensors[slot].data<float>());
  impl_->requests[slot].start_async();
  impl_->asyncInFlight[slot] = true;
  impl_->nextSingleSlot = slot ^ 1U;
  return slot;
}

std::vector<Detection> RetinaFaceDetector::finishSingleFrame(std::size_t slot,
                                                             int width,
                                                             int height,
                                                             float scoreThreshold) {
  if (slot >= 2U || !impl_->asyncInFlight[slot]) throw std::runtime_error("invalid async single-frame slot");
  try {
    impl_->requests[slot].wait();
  } catch (...) {
    impl_->asyncInFlight[slot] = false;
    throw;
  }
  impl_->asyncInFlight[slot] = false;
  ov::Tensor bboxTensor = impl_->requests[slot].get_tensor(impl_->bboxOutput);
  ov::Tensor scoreTensor = impl_->requests[slot].get_tensor(impl_->scoreOutput);
  std::vector<Detection> detections =
      decodeDetections(bboxTensor, scoreTensor, impl_->anchors, width, height, scoreThreshold);
  detections = nonMaxSuppression(std::move(detections), 0.4F, 256U);
  for (Detection& detection : detections) detection.box = clipBox(detection.box, width, height);
  return detections;
}

void RetinaFaceDetector::cancelSingleFrame(std::size_t slot) noexcept {
  if (slot >= 2U || !impl_->asyncInFlight[slot]) return;
  try { impl_->requests[slot].wait(); } catch (...) {}
  impl_->asyncInFlight[slot] = false;
}

void RetinaFaceDetector::releaseDetailPass() noexcept {
  impl_->frame = Impl::FramePass{};
}

std::vector<Detection> RetinaFaceDetector::detectUnclipped(const std::vector<std::uint8_t>& rgb,
                                                           int width,
                                                           int height,
                                                           float scoreThreshold) {
  impl_->drainAsyncSlots();
  if (width <= 0 || height <= 0 || rgb.size() != static_cast<std::size_t>(width) *
                                                     static_cast<std::size_t>(height) * 3U) {
    throw std::runtime_error("invalid frame dimensions");
  }
  float* input = impl_->inputTensors[0].data<float>();
  resizeBgr(rgb, width, height, input);
  impl_->requests[0].infer();
  ov::Tensor bboxTensor = impl_->requests[0].get_tensor(impl_->bboxOutput);
  ov::Tensor scoreTensor = impl_->requests[0].get_tensor(impl_->scoreOutput);
  std::vector<Detection> detections =
      decodeDetections(bboxTensor, scoreTensor, impl_->anchors, width, height, scoreThreshold);
  return nonMaxSuppression(std::move(detections), 0.4F, 256U);
}

std::vector<Detection> RetinaFaceDetector::detect(const std::vector<std::uint8_t>& rgb,
                                                  int width,
                                                  int height,
                                                  float scoreThreshold) {
  std::vector<Detection> detections = detectUnclipped(rgb, width, height, scoreThreshold);
  for (Detection& detection : detections) detection.box = clipBox(detection.box, width, height);
  return detections;
}

std::vector<Detection> RetinaFaceDetector::detectDetailed(const std::vector<std::uint8_t>& rgb,
                                                          int width,
                                                          int height,
                                                          float scoreThreshold) {
  impl_->drainAsyncSlots();
  if (width <= 0 || height <= 0 || rgb.size() != static_cast<std::size_t>(width) *
                                                     static_cast<std::size_t>(height) * 3U) {
    throw std::runtime_error("invalid frame dimensions");
  }
  Impl::FramePass& pass = impl_->framePass(width, height);
  ov::Tensor input = pass.request.get_input_tensor();
  copyPaddedFrame(rgb, width, height, input, pass.width, pass.height);
  pass.request.start_async();
  std::vector<Detection> detections;
  try {
    // Faces above the frame pass's largest anchor (512 model pixels, 410 frame pixels) come from the whole frame at
    // 640x640, as in standard detail; its resize runs on the CPU while the device works on the frame pass.
    detections = detectUnclipped(rgb, width, height, scoreThreshold);
    pass.request.wait();
  } catch (...) {
    try { pass.request.wait(); } catch (...) {}
    throw;
  }
  ov::Tensor bboxTensor = pass.request.get_tensor(pass.bboxOutput);
  ov::Tensor scoreTensor = pass.request.get_tensor(pass.scoreOutput);
  std::vector<Detection> small = nonMaxSuppression(
      decodeDetections(bboxTensor, scoreTensor, pass.anchors, pass.width, pass.height, scoreThreshold), 0.4F, 256U);
  detections.insert(detections.end(), small.begin(), small.end());
  std::vector<Detection> kept;
  kept.reserve(detections.size());
  for (Detection detection : detections) {
    // Clip once to the real frame before global NMS; a box only in the padding drops out.
    detection.box = clipBox(detection.box, width, height);
    if (validBox(detection.box)) kept.push_back(detection);
  }
  return kept;
}

}  // namespace otc::face
