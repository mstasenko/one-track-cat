#pragma once

#include "video_frame.hpp"

#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <deque>
#include <exception>
#include <functional>
#include <mutex>
#include <optional>
#include <thread>
#include <utility>

namespace otc::upscale {

// Bounded single-producer background reader mirroring FrameWriter so pipe
// reads and frame-repeat checks overlap with GPU inference without unbounded
// host memory growth.
class FrameReader final {
 public:
  using ReadCallback = std::function<std::optional<SourceFrame>()>;
  using CancelCallback = std::function<bool()>;

  static constexpr std::size_t kCapacity = 2U;

  explicit FrameReader(ReadCallback read, CancelCallback cancelled = {})
      : read_(std::move(read)), cancelRequested_(std::move(cancelled)),
        worker_([this] { run(); }) {}

  ~FrameReader() noexcept {
    cancel();
    if (worker_.joinable()) worker_.join();
  }

  FrameReader(const FrameReader&) = delete;
  FrameReader& operator=(const FrameReader&) = delete;

  std::optional<SourceFrame> next() {
    std::unique_lock lock(mutex_);
    for (;;) {
      cv_.wait_for(lock, std::chrono::milliseconds(100), [this] {
        return cancelled_ || error_ || eof_ || !queue_.empty();
      });
      if (!queue_.empty()) {
        auto frame = std::move(queue_.front());
        queue_.pop_front();
        lock.unlock();
        cv_.notify_one();
        return frame;
      }
      if (cancelled_) return std::nullopt;
      if (externallyCancelled()) {
        cancelled_ = true;
        error_ = nullptr;
        lock.unlock();
        cv_.notify_all();
        return std::nullopt;
      }
      if (error_) std::rethrow_exception(std::exchange(error_, nullptr));
      if (eof_) return std::nullopt;
    }
  }

  void cancel() noexcept {
    {
      std::lock_guard lock(mutex_);
      cancelled_ = true;
      error_ = nullptr;
      queue_.clear();
    }
    cv_.notify_all();
  }

  void join() noexcept {
    if (worker_.joinable()) worker_.join();
  }

 private:
  bool externallyCancelled() const { return cancelRequested_ && cancelRequested_(); }

  void fail(std::exception_ptr error) noexcept {
    {
      std::lock_guard lock(mutex_);
      if (!error_) error_ = std::move(error);
      eof_ = true;
    }
    cv_.notify_all();
  }

  void run() noexcept {
    try {
      for (;;) {
        bool ready = false;
        {
          std::unique_lock lock(mutex_);
          ready = cv_.wait_for(lock, std::chrono::milliseconds(100), [this] {
            return cancelled_ || queue_.size() < kCapacity;
          });
          if (cancelled_) return;
        }
        if (externallyCancelled()) {
          cancel();
          return;
        }
        if (!ready) continue;

        auto frame = read_();
        {
          std::lock_guard lock(mutex_);
          if (cancelled_) return;
          if (!frame) {
            eof_ = true;
            cv_.notify_all();
            return;
          }
          queue_.push_back(std::move(*frame));
        }
        cv_.notify_one();
      }
    } catch (...) {
      fail(std::current_exception());
    }
  }

  ReadCallback read_;
  CancelCallback cancelRequested_;
  mutable std::mutex mutex_;
  std::condition_variable cv_;
  std::deque<SourceFrame> queue_;
  std::exception_ptr error_;
  bool eof_ = false;
  bool cancelled_ = false;
  std::thread worker_;
};

}  // namespace otc::upscale
