#include "retinaface.hpp"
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
constexpr std::array<int, 3> strides{8, 16, 32};
constexpr std::array<std::array<int, 2>, 3> minimumSizes{{{{16, 32}}, {{64, 128}}, {{256, 512}}}};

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

std::vector<RetinaFaceDetector::Anchor> makeAnchors() {
  std::vector<RetinaFaceDetector::Anchor> anchors;
  anchors.reserve(16800U);
  for (std::size_t level = 0; level < strides.size(); ++level) {
    const int featureSize = modelSize / strides[level];
    for (int y = 0; y < featureSize; ++y) {
      for (int x = 0; x < featureSize; ++x) {
        for (int minimumSize : minimumSizes[level]) {
          anchors.push_back({(static_cast<float>(x) + 0.5F) * static_cast<float>(strides[level]) /
                                 static_cast<float>(modelSize),
                             (static_cast<float>(y) + 0.5F) * static_cast<float>(strides[level]) /
                                 static_cast<float>(modelSize),
                             static_cast<float>(minimumSize) / static_cast<float>(modelSize),
                             static_cast<float>(minimumSize) / static_cast<float>(modelSize)});
        }
      }
    }
  }
  return anchors;
}

std::vector<Detection> decodeDetections(
    ov::Tensor& bboxTensor,
    ov::Tensor& scoreTensor,
    const std::vector<RetinaFaceDetector::Anchor>& anchors,
    int width,
    int height,
    float scoreThreshold) {
  if (bboxTensor.get_element_type() != ov::element::f32 || scoreTensor.get_element_type() != ov::element::f32 ||
      bboxTensor.get_size() < anchors.size() * 4U || scoreTensor.get_size() < anchors.size() * 2U) {
    throw std::runtime_error("RetinaFace outputs have an unexpected type or shape");
  }
  const float* boxes = bboxTensor.data<float>();
  const float* scores = scoreTensor.data<float>();
  std::vector<Detection> detections;
  detections.reserve(256U);
  for (std::size_t index = 0; index < anchors.size(); ++index) {
    const float score = scores[index * 2U + 1U];
    if (!std::isfinite(score) || score < scoreThreshold) continue;
    const RetinaFaceDetector::Anchor& anchor = anchors[index];
    const float centerX = anchor.centerX + boxes[index * 4U] * 0.1F * anchor.width;
    const float centerY = anchor.centerY + boxes[index * 4U + 1U] * 0.1F * anchor.height;
    const float boxWidth = anchor.width * std::exp(std::clamp(boxes[index * 4U + 2U] * 0.2F, -10.0F, 10.0F));
    const float boxHeight = anchor.height * std::exp(std::clamp(boxes[index * 4U + 3U] * 0.2F, -10.0F, 10.0F));
    const Box box{(centerX - boxWidth * 0.5F) * static_cast<float>(width),
                  (centerY - boxHeight * 0.5F) * static_cast<float>(height),
                  (centerX + boxWidth * 0.5F) * static_cast<float>(width),
                  (centerY + boxHeight * 0.5F) * static_cast<float>(height)};
    // A crop edge is artificial.  Use its intersection only to reject boxes
    // with no meaningful region overlap, but retain the decoded box through
    // local NMS so a face crossing overlapping crop edges is not fragmented.
    const Box regionIntersection = clipBox(box, width, height);
    if (validBox(regionIntersection)) detections.push_back({box, score});
  }
  return detections;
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

ov::CompiledModel compileModel(ov::Core& core,
                               const std::filesystem::path& modelXml,
                               const std::string& device) {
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
      return core.compile_model(modelXml.string(), device, cached);
    } catch (const ov::Exception&) {
      // Retry without persistent blob cache on cache corruption/permission errors.
    }
  }
  return core.compile_model(core.read_model(modelXml.string()), device, properties);
}

}  // namespace

class RetinaFaceDetector::Impl {
 public:
  Impl(const std::filesystem::path& modelXml, const std::string& device)
      : core(), compiled(compileModel(core, modelXml, device)),
        anchors(makeAnchors()), deviceName(device) {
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
  std::vector<std::uint8_t> prevFrame;
  int prevWidth = 0;
  int prevHeight = 0;
  float prevThreshold = -1.0F;
  std::vector<Region> prevRegions;
  std::vector<std::vector<Detection>> prevRegionDetections;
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

namespace {

bool sameRegions(const std::vector<Region>& left, const std::vector<Region>& right) noexcept {
  if (left.size() != right.size()) return false;
  for (std::size_t i = 0U; i < left.size(); ++i) {
    if (left[i].x != right[i].x || left[i].y != right[i].y ||
        left[i].width != right[i].width || left[i].height != right[i].height) {
      return false;
    }
  }
  return true;
}

}  // namespace

std::vector<Detection> RetinaFaceDetector::detectRegions(const std::vector<std::uint8_t>& rgb,
                                                         int width,
                                                         int height,
                                                         const std::vector<Region>& regions,
                                                         float scoreThreshold) {
  impl_->drainAsyncSlots();
  if (width <= 0 || height <= 0 || rgb.size() != static_cast<std::size_t>(width) *
                                                     static_cast<std::size_t>(height) * 3U) {
    throw std::runtime_error("invalid frame dimensions");
  }
  for (const Region& region : regions) {
    if (region.x < 0 || region.y < 0 || region.width <= 0 || region.height <= 0 ||
        region.width > width || region.height > height || region.x > width - region.width ||
        region.y > height - region.height) {
      throw std::runtime_error("invalid detection region");
    }
  }
  if (regions.empty()) return {};

  const bool cacheTiles = regions.size() > 1U;
  const bool cacheValid = cacheTiles && impl_->prevWidth == width && impl_->prevHeight == height &&
                          impl_->prevThreshold == scoreThreshold &&
                          sameRegions(impl_->prevRegions, regions) &&
                          impl_->prevRegionDetections.size() == regions.size();
  std::vector<std::vector<Detection>> localDetections(regions.size());
  std::vector<std::size_t> dirtyIndices;
  dirtyIndices.reserve(regions.size());
  for (std::size_t index = 0U; index < regions.size(); ++index) {
    const Region& r = regions[index];
    if (cacheValid && regionBytesEqual(impl_->prevFrame, rgb, width, height, r.x, r.y, r.width, r.height)) {
      localDetections[index] = impl_->prevRegionDetections[index];
    } else {
      dirtyIndices.push_back(index);
    }
  }

  const auto prepareRegion = [&](const Region& region, std::size_t inputIndex) {
    resizeBgrRegion(rgb, width, height, region.x, region.y, region.width, region.height,
                    impl_->inputTensors[inputIndex].data<float>());
  };

  if (!dirtyIndices.empty()) {
    if (impl_->deviceName.rfind("GPU", 0U) != 0U) {
      for (const std::size_t regionIndex : dirtyIndices) {
        const Region& region = regions[regionIndex];
        prepareRegion(region, 0U);
        impl_->requests[0].infer();
        ov::Tensor bboxTensor = impl_->requests[0].get_tensor(impl_->bboxOutput);
        ov::Tensor scoreTensor = impl_->requests[0].get_tensor(impl_->scoreOutput);
        std::vector<Detection> local = decodeDetections(bboxTensor, scoreTensor, impl_->anchors,
                                                        region.width, region.height, scoreThreshold);
        localDetections[regionIndex] = nonMaxSuppression(std::move(local), 0.4F, 256U);
      }
    } else {
      std::array<bool, 2> inFlight{false, false};
      const auto drainInFlight = [&]() noexcept {
        for (std::size_t slot = 0U; slot < 2U; ++slot) {
          if (inFlight[slot]) {
            try { impl_->requests[slot].wait(); } catch (...) {}
            inFlight[slot] = false;
          }
        }
      };
      try {
        prepareRegion(regions[dirtyIndices.front()], 0U);
        impl_->requests[0].start_async();
        inFlight[0] = true;
        for (std::size_t step = 0U; step < dirtyIndices.size(); ++step) {
          const std::size_t current = step & 1U;
          const std::size_t next = current ^ 1U;
          const std::size_t regionIndex = dirtyIndices[step];
          if (step + 1U < dirtyIndices.size()) {
            // Overlap CPU resize/pack + async launch of slot k+1 with GPU inference of slot k.
            prepareRegion(regions[dirtyIndices[step + 1U]], next);
            impl_->requests[next].start_async();
            inFlight[next] = true;
          }
          impl_->requests[current].wait();
          inFlight[current] = false;

          ov::Tensor bboxTensor = impl_->requests[current].get_tensor(impl_->bboxOutput);
          ov::Tensor scoreTensor = impl_->requests[current].get_tensor(impl_->scoreOutput);
          std::vector<Detection> local = decodeDetections(bboxTensor, scoreTensor, impl_->anchors,
                                                          regions[regionIndex].width, regions[regionIndex].height,
                                                          scoreThreshold);
          localDetections[regionIndex] = nonMaxSuppression(std::move(local), 0.4F, 256U);
        }
      } catch (...) {
        drainInFlight();
        throw;
      }
    }
  }

  if (cacheTiles) {
    impl_->prevFrame.assign(rgb.begin(), rgb.end());
    impl_->prevWidth = width;
    impl_->prevHeight = height;
    impl_->prevThreshold = scoreThreshold;
    impl_->prevRegions = regions;
    impl_->prevRegionDetections = localDetections;
  }

  std::vector<Detection> detections;
  detections.reserve(regions.size() * 4U);
  for (std::size_t index = 0U; index < regions.size(); ++index) {
    const Region& region = regions[index];
    for (Detection detection : localDetections[index]) {
      // Local boxes may extend outside an artificial crop.  Translate first,
      // then clip once to the actual frame before global NMS.
      detection.box.x1 += static_cast<float>(region.x);
      detection.box.x2 += static_cast<float>(region.x);
      detection.box.y1 += static_cast<float>(region.y);
      detection.box.y2 += static_cast<float>(region.y);
      detection.box = clipBox(detection.box, width, height);
      detections.push_back(detection);
    }
  }
  return detections;
}

}  // namespace otc::face
