#pragma once

#include "face_types.hpp"

#include <vector>

namespace otc::face {

// A RetinaFace prior box, normalised to the network input size.
struct Anchor {
  float centerX;
  float centerY;
  float width;
  float height;
};

// Prior boxes for a network input of width x height, in the order of the model's outputs: strides 8, 16 and 32, each
// row by row with two sizes per cell. A feature map has ceil(side / stride) cells per side; 640x640 gives 16,800.
std::vector<Anchor> retinaFaceAnchors(int width, int height);

// Boxes of the anchors scoring at least scoreThreshold, in pixels of a width x height input (4 box values and 2 class
// scores per anchor). Boxes are not clipped; one wholly outside the input is dropped.
std::vector<Detection> decodeDetections(const float* boxes,
                                        const float* scores,
                                        const std::vector<Anchor>& anchors,
                                        int width,
                                        int height,
                                        float scoreThreshold);

}  // namespace otc::face
