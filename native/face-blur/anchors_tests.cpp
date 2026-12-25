#include "anchors.hpp"

#include <cmath>
#include <cstddef>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <vector>

namespace {

using otc::face::Anchor;

void require(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(message);
}

bool near(float actual, float expected) { return std::fabs(actual - expected) <= 1e-6F; }

// The detector's fixed 640x640 priors before anchors were generalised, kept verbatim as the reference.
std::vector<Anchor> fixed640Anchors() {
  constexpr int modelSize = 640;
  constexpr int strides[3] = {8, 16, 32};
  constexpr int minimumSizes[3][2] = {{16, 32}, {64, 128}, {256, 512}};
  std::vector<Anchor> anchors;
  for (std::size_t level = 0; level < 3U; ++level) {
    const int featureSize = modelSize / strides[level];
    for (int y = 0; y < featureSize; ++y) {
      for (int x = 0; x < featureSize; ++x) {
        for (int minimumSize : minimumSizes[level]) {
          anchors.push_back({(static_cast<float>(x) + 0.5F) * static_cast<float>(strides[level]) / static_cast<float>(modelSize),
                             (static_cast<float>(y) + 0.5F) * static_cast<float>(strides[level]) / static_cast<float>(modelSize),
                             static_cast<float>(minimumSize) / static_cast<float>(modelSize),
                             static_cast<float>(minimumSize) / static_cast<float>(modelSize)});
        }
      }
    }
  }
  return anchors;
}

void requireSquareModelUnchanged() {
  const std::vector<Anchor> expected = fixed640Anchors();
  const std::vector<Anchor> actual = otc::face::retinaFaceAnchors(640, 640);
  require(actual.size() == 16800U && expected.size() == 16800U, "640x640 has 16,800 anchors");
  for (std::size_t index = 0; index < actual.size(); ++index) {
    require(actual[index].centerX == expected[index].centerX && actual[index].centerY == expected[index].centerY &&
                actual[index].width == expected[index].width && actual[index].height == expected[index].height,
            "640x640 anchors are bit-identical to the fixed model's");
  }
}

void requireFrameSizedModel() {
  // 1088x1920: 136x240, 68x120 and 34x60 cells, two anchors each, normalised to the input's own width and height.
  const std::vector<Anchor> padded = otc::face::retinaFaceAnchors(1920, 1088);
  require(padded.size() == 2U * (136U * 240U + 68U * 120U + 34U * 60U), "1088x1920 anchor count");
  require(near(padded.front().centerX, 4.0F / 1920.0F) && near(padded.front().centerY, 4.0F / 1088.0F) &&
              near(padded.front().width, 16.0F / 1920.0F) && near(padded.front().height, 16.0F / 1088.0F),
          "first stride-8 anchor");
  const Anchor& last = padded.back();
  require(near(last.centerX, 59.5F * 32.0F / 1920.0F) && near(last.centerY, 33.5F * 32.0F / 1088.0F) &&
              near(last.width, 512.0F / 1920.0F) && near(last.height, 512.0F / 1088.0F),
          "last stride-32 anchor");
  // A side that is not a multiple of a stride rounds its cell count up, as the network's strided convolutions do.
  require(otc::face::retinaFaceAnchors(1920, 1080).size() == 2U * (135U * 240U + 68U * 120U + 34U * 60U), "1080x1920 rounds up");
}

void requireDecode() {
  const std::vector<Anchor> anchors{{0.5F, 0.5F, 0.25F, 0.5F}, {0.5F, 0.5F, 0.25F, 0.5F}, {2.0F, 2.0F, 0.1F, 0.1F},
                                    {0.5F, 0.5F, 0.25F, 0.5F}};
  // Anchor 0 decodes to its prior; 1 scores below the threshold; 2 lies wholly outside the input; 3 has a NaN score.
  const std::vector<float> boxes(anchors.size() * 4U, 0.0F);
  const std::vector<float> scores{0.0F, 0.9F, 0.0F, 0.4F, 0.0F, 0.9F, 0.0F, std::numeric_limits<float>::quiet_NaN()};
  const std::vector<otc::face::Detection> detections =
      otc::face::decodeDetections(boxes.data(), scores.data(), anchors, 1920, 1088, 0.5F);
  require(detections.size() == 1U, "only the in-frame anchor above the threshold decodes");
  const otc::face::Box& box = detections.front().box;
  require(near(box.x1, 720.0F) && near(box.y1, 272.0F) && near(box.x2, 1200.0F) && near(box.y2, 816.0F), "prior box in pixels");
  require(detections.front().score == 0.9F, "score kept");
}

}  // namespace

int main() {
  try {
    requireSquareModelUnchanged();
    requireFrameSizedModel();
    requireDecode();
  } catch (const std::exception& error) {
    std::cerr << "anchor test failed: " << error.what() << '\n';
    return 1;
  }
  std::cout << "anchor tests passed\n";
  return 0;
}
