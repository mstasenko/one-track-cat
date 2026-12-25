#include "anchors.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <stdexcept>

namespace otc::face {

namespace {

constexpr std::array<int, 3> strides{8, 16, 32};
constexpr std::array<std::array<int, 2>, 3> minimumSizes{{{{16, 32}}, {{64, 128}}, {{256, 512}}}};

}  // namespace

std::vector<Anchor> retinaFaceAnchors(int width, int height) {
  if (width < 1 || height < 1) throw std::runtime_error("invalid network input size");
  std::vector<Anchor> anchors;
  for (std::size_t level = 0; level < strides.size(); ++level) {
    const int stride = strides[level];
    const int columns = (width + stride - 1) / stride;
    const int rows = (height + stride - 1) / stride;
    for (int y = 0; y < rows; ++y) {
      for (int x = 0; x < columns; ++x) {
        for (int minimumSize : minimumSizes[level]) {
          anchors.push_back({(static_cast<float>(x) + 0.5F) * static_cast<float>(stride) / static_cast<float>(width),
                             (static_cast<float>(y) + 0.5F) * static_cast<float>(stride) / static_cast<float>(height),
                             static_cast<float>(minimumSize) / static_cast<float>(width),
                             static_cast<float>(minimumSize) / static_cast<float>(height)});
        }
      }
    }
  }
  return anchors;
}

std::vector<Detection> decodeDetections(const float* boxes,
                                        const float* scores,
                                        const std::vector<Anchor>& anchors,
                                        int width,
                                        int height,
                                        float scoreThreshold) {
  std::vector<Detection> detections;
  detections.reserve(256U);
  for (std::size_t index = 0; index < anchors.size(); ++index) {
    const float score = scores[index * 2U + 1U];
    if (!std::isfinite(score) || score < scoreThreshold) continue;
    const Anchor& anchor = anchors[index];
    const float centerX = anchor.centerX + boxes[index * 4U] * 0.1F * anchor.width;
    const float centerY = anchor.centerY + boxes[index * 4U + 1U] * 0.1F * anchor.height;
    const float boxWidth = anchor.width * std::exp(std::clamp(boxes[index * 4U + 2U] * 0.2F, -10.0F, 10.0F));
    const float boxHeight = anchor.height * std::exp(std::clamp(boxes[index * 4U + 3U] * 0.2F, -10.0F, 10.0F));
    const Box box{(centerX - boxWidth * 0.5F) * static_cast<float>(width),
                  (centerY - boxHeight * 0.5F) * static_cast<float>(height),
                  (centerX + boxWidth * 0.5F) * static_cast<float>(width),
                  (centerY + boxHeight * 0.5F) * static_cast<float>(height)};
    // An input edge may be artificial (a crop or padding). Use its intersection only to reject boxes with no
    // meaningful overlap, but keep the decoded box through NMS so a face crossing that edge is not fragmented.
    const Box inputIntersection = clipBox(box, width, height);
    if (validBox(inputIntersection)) detections.push_back({box, score});
  }
  return detections;
}

}  // namespace otc::face
