#pragma once

#include <array>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdlib>
#include <cstring>
#include <ostream>

namespace otc::face {

// OTC_TIMINGS=1 sums the wall time of each worker stage and prints one stderr line at a clean exit, for profiling.
// Off, a measurement costs one branch. Stages do not overlap, so their sum stays below the worker's wall time.
class StageTimers {
  using Clock = std::chrono::steady_clock;

 public:
  enum Stage : std::size_t { read, lookup, compile, detect, track, render, write, stageCount };

  // decltype(auto) keeps a returned reference a reference.
  template <typename Work>
  decltype(auto) timed(Stage stage, Work&& work) {
    if (!enabled_) return work();
    const Scope scope{milliseconds_[stage]};
    return work();
  }

  void print(std::ostream& output, std::size_t frames, std::size_t detectedFrames) const {
    if (!enabled_) return;
    static constexpr std::array<const char*, stageCount> names{"read", "lookup", "compile", "detect", "track", "render", "write"};
    output << "otc-face-blur: timings frames=" << frames << " detected=" << detectedFrames
           << " wall_ms=" << std::lround(elapsedMilliseconds(started_));
    for (std::size_t stage = 0U; stage < stageCount; ++stage) {
      output << ' ' << names[stage] << "_ms=" << std::lround(milliseconds_[stage]);
    }
    output << '\n';
  }

 private:
  struct Scope {
    double& total;
    Clock::time_point start = Clock::now();
    ~Scope() { total += elapsedMilliseconds(start); }
  };

  static double elapsedMilliseconds(Clock::time_point start) {
    return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
  }

  bool enabled_ = std::getenv("OTC_TIMINGS") != nullptr && std::strcmp(std::getenv("OTC_TIMINGS"), "1") == 0;
  Clock::time_point started_ = Clock::now();
  std::array<double, stageCount> milliseconds_{};
};

}  // namespace otc::face
