#include "tracker.hpp"

#include <cmath>
#include <iostream>
#include <stdexcept>
#include <vector>

namespace {

using otc::face::Box;
using otc::face::Detection;

void require(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(message);
}

Detection faceAt(float centerX, float centerY, float side) {
  const float half = side * 0.5F;
  return {{centerX - half, centerY - half, centerX + half, centerY + half}, 0.9F};
}

float centerX(const Box& box) { return (box.x1 + box.x2) * 0.5F; }

// A re-acquired face must take its velocity from the last real observation. Measured against the box predicted
// through a miss run, a 1 px jitter at 60 fps became -1,140 px/s and flung the held mask 342 px off a static face.
void heldMaskStaysOnStaticFaceAfterReacquire() {
  otc::face::FaceTracker tracker;
  constexpr int width = 1920;
  constexpr int height = 1080;
  constexpr float hold = 0.3F;
  require(tracker.update({faceAt(960.0F, 540.0F, 200.0F)}, 0.0, hold, width, height).size() == 1U, "acquire");
  require(tracker.update({faceAt(961.0F, 540.0F, 200.0F)}, 1.0 / 60.0, hold, width, height).size() == 1U, "jitter");
  for (int frame = 2; frame < 20; ++frame) {
    require(tracker.update({}, frame / 60.0, hold, width, height).size() == 1U, "first miss run held");
  }
  require(tracker.update({faceAt(960.0F, 540.0F, 200.0F)}, 20.0 / 60.0, hold, width, height).size() == 1U,
          "reacquire");
  std::vector<Box> held;
  for (int frame = 21; frame <= 38; ++frame) held = tracker.update({}, frame / 60.0, hold, width, height);
  require(held.size() == 1U, "second miss run held through its duration");
  require(std::abs(centerX(held[0]) - 960.0F) < 30.0F, "held mask stays on the static face");
}

// Real motion across a miss run is still predicted from the two observations: 40 px in 0.2 s is 200 px/s.
void velocitySpansTheMissRun() {
  otc::face::FaceTracker tracker;
  require(tracker.update({faceAt(500.0F, 300.0F, 120.0F)}, 0.0, 1.0F, 1280, 720).size() == 1U, "acquire");
  require(tracker.update({}, 0.1, 1.0F, 1280, 720).size() == 1U, "miss");
  require(tracker.update({faceAt(540.0F, 300.0F, 120.0F)}, 0.2, 1.0F, 1280, 720).size() == 1U, "reacquire");
  const std::vector<Box> held = tracker.update({}, 0.3, 1.0F, 1280, 720);
  require(held.size() == 1U, "held");
  require(std::abs(centerX(held[0]) - 560.0F) < 1.0F, "prediction uses velocity between observations");
}

}  // namespace

int main() {
  try {
    heldMaskStaysOnStaticFaceAfterReacquire();
    velocitySpansTheMissRun();
  } catch (const std::exception& error) {
    std::cerr << "tracker test failed: " << error.what() << '\n';
    return 1;
  }
  std::cout << "tracker tests passed\n";
  return 0;
}
