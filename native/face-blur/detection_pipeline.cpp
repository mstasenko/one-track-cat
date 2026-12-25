#include "detection_pipeline.hpp"

namespace otc::face {

std::vector<Detection> detectFrame(RetinaFaceDetector& detector,
                                   const std::vector<std::uint8_t>& frame,
                                   int width,
                                   int height,
                                   const Effect* effect) {
  const float threshold = effect == nullptr ? 0.55F : faceScoreThresholdForSensitivity(effect->sensitivity);
  if (effect == nullptr || !effect->detail) return detector.detect(frame, width, height, threshold);

  return nonMaxSuppression(detector.detectDetailed(frame, width, height, threshold), 0.4F, 256U);
}

}  // namespace otc::face
