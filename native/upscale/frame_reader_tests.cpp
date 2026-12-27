#include "frame_reader.hpp"

#include <atomic>
#include <cassert>
#include <chrono>
#include <stdexcept>
#include <thread>
#include <vector>

namespace {

using otc::upscale::FrameReader;
using otc::upscale::RgbFrame;
using otc::upscale::SourceFrame;

SourceFrame makeFrame(std::uint64_t index) {
  return SourceFrame{index, RgbFrame{1, 1, {static_cast<std::uint8_t>(index), 0U, 0U}}, false, false};
}

void testOrderedBoundedPrefetch() {
  std::atomic<int> produced{0};
  FrameReader reader([&]() -> std::optional<SourceFrame> {
    const int n = produced.fetch_add(1);
    if (n >= 5) return std::nullopt;
    return makeFrame(static_cast<std::uint64_t>(n));
  });
  for (std::uint64_t expected = 0U; expected < 5U; ++expected) {
    auto frame = reader.next();
    assert(frame.has_value());
    assert(frame->index == expected);
    assert(frame->frame.pixels.at(0) == static_cast<std::uint8_t>(expected));
  }
  assert(!reader.next().has_value());
  reader.join();
}

void testErrorDeliveredAfterQueuedFrames() {
  int produced = 0;
  FrameReader reader([&]() -> std::optional<SourceFrame> {
    if (produced < 2) return makeFrame(static_cast<std::uint64_t>(produced++));
    throw std::runtime_error("truncated frame");
  });
  assert(reader.next()->index == 0U);
  assert(reader.next()->index == 1U);
  bool threw = false;
  try {
    (void)reader.next();
  } catch (const std::runtime_error& error) {
    threw = std::string(error.what()) == "truncated frame";
  }
  assert(threw);
  reader.join();
}

void testExternalCancellation() {
  std::atomic<bool> cancel{false};
  std::atomic<int> produced{0};
  FrameReader reader([&]() -> std::optional<SourceFrame> {
    const int n = produced.fetch_add(1);
    if (n >= 10) return std::nullopt;
    return makeFrame(static_cast<std::uint64_t>(n));
  }, [&] { return cancel.load(); });
  assert(reader.next()->index == 0U);
  cancel.store(true);
  reader.cancel();
  assert(!reader.next().has_value());
  reader.join();
}

void testExternalCancellationBeatsError() {
  std::atomic<bool> cancel{false};
  FrameReader reader([&]() -> std::optional<SourceFrame> {
    cancel.store(true);
    throw std::runtime_error("partial frame on cancel teardown");
  }, [&] { return cancel.load(); });
  assert(!reader.next().has_value());
  reader.join();
}

}  // namespace

int main() {
  testOrderedBoundedPrefetch();
  testErrorDeliveredAfterQueuedFrames();
  testExternalCancellation();
  testExternalCancellationBeatsError();
  return 0;
}
