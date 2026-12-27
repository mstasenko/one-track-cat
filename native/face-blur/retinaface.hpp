#pragma once

#include "face_types.hpp"

#include <cstdint>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

namespace otc::face {

std::vector<std::string> openVinoDeviceCandidates(const std::string& requested);
// Returns an authoritative CPU/iGPU/dGPU label when OpenVINO exposes DEVICE_TYPE.
// An empty result means the runtime did not provide enough information to label the GPU.
std::string openVinoDeviceHardwareLabel(const std::string& device);

class RetinaFaceDetector {
 public:
  RetinaFaceDetector(const std::filesystem::path& modelXml, const std::string& device);

  std::vector<Detection> detect(const std::vector<std::uint8_t>& rgb,
                                int width,
                                int height,
                                float scoreThreshold);

  // Small-face detail: the whole frame at 1.25 times its size (anchors of 13 to 410 frame pixels) plus the whole frame
  // at 640x640 for larger faces. Boxes are clipped to the frame; the caller merges them with NMS.
  std::vector<Detection> detectDetailed(const std::vector<std::uint8_t>& rgb,
                                        int width,
                                        int height,
                                        float scoreThreshold);

  bool supportsAsyncSingleFrame() const noexcept;
  std::size_t submitSingleFrame(const std::vector<std::uint8_t>& rgb, int width, int height);
  std::vector<Detection> finishSingleFrame(std::size_t slot,
                                           int width,
                                           int height,
                                           float scoreThreshold);
  void cancelSingleFrame(std::size_t slot) noexcept;
  void releaseDetailPass() noexcept;

 private:
  std::vector<Detection> detectUnclipped(const std::vector<std::uint8_t>& rgb,
                                         int width,
                                         int height,
                                         float scoreThreshold);

  class Impl;
  std::shared_ptr<Impl> impl_;
};

}  // namespace otc::face
