#pragma once

#include <algorithm>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <exception>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>

namespace otc::upscale {

// Shared bounded 4-thread pool for exact row-band resize and Flash plane packing.
class BoundedWorkerPool final {
 public:
  explicit BoundedWorkerPool(std::size_t workerCount = 4U) {
    workers_.reserve(workerCount);
    try {
      for (std::size_t i = 0U; i < workerCount; ++i) {
        workers_.emplace_back([this]() { runWorker(); });
      }
    } catch (...) {
      shutdown();
      throw;
    }
  }

  ~BoundedWorkerPool() { shutdown(); }

  BoundedWorkerPool(const BoundedWorkerPool&) = delete;
  BoundedWorkerPool& operator=(const BoundedWorkerPool&) = delete;

  void shutdown() noexcept {
    {
      std::lock_guard<std::mutex> lock(mutex_);
      stopping_ = true;
    }
    cv_.notify_all();
    for (auto& worker : workers_) {
      if (worker.joinable()) worker.join();
    }
  }

  void parallelFor(std::size_t taskCount, const std::function<void(std::size_t)>& fn) {
    if (taskCount == 0U) return;
    if (taskCount == 1U || workers_.empty()) {
      for (std::size_t i = 0U; i < taskCount; ++i) fn(i);
      return;
    }
    std::unique_lock<std::mutex> runLock(runMutex_);
    {
      std::lock_guard<std::mutex> lock(mutex_);
      task_ = &fn;
      taskCount_ = taskCount;
      nextIndex_ = 0U;
      remaining_ = taskCount;
      error_ = nullptr;
      ++generation_;
    }
    cv_.notify_all();
    drainTasks(generation_);
    std::unique_lock<std::mutex> lock(mutex_);
    doneCv_.wait(lock, [this]() { return remaining_ == 0U; });
    auto err = error_;
    task_ = nullptr;
    error_ = nullptr;
    lock.unlock();
    if (err) std::rethrow_exception(err);
  }

 private:
  void drainTasks(std::uint64_t generation) {
    while (true) {
      std::size_t index = 0U;
      const std::function<void(std::size_t)>* fn = nullptr;
      {
        std::lock_guard<std::mutex> lock(mutex_);
        if (generation != generation_ || nextIndex_ >= taskCount_ || !task_) return;
        index = nextIndex_++;
        fn = task_;
      }
      std::exception_ptr err;
      try {
        (*fn)(index);
      } catch (...) {
        err = std::current_exception();
      }
      bool finished = false;
      {
        std::lock_guard<std::mutex> lock(mutex_);
        if (err && !error_) error_ = err;
        if (--remaining_ == 0U) finished = true;
      }
      if (finished) doneCv_.notify_one();
    }
  }

  void runWorker() {
    std::uint64_t seen = 0U;
    while (true) {
      std::uint64_t current = 0U;
      {
        std::unique_lock<std::mutex> lock(mutex_);
        cv_.wait(lock, [this, seen]() { return stopping_ || generation_ != seen; });
        if (stopping_) return;
        current = generation_;
      }
      seen = current;
      drainTasks(current);
    }
  }

  std::mutex runMutex_;
  std::mutex mutex_;
  std::condition_variable cv_;
  std::condition_variable doneCv_;
  std::vector<std::thread> workers_;
  const std::function<void(std::size_t)>* task_ = nullptr;
  std::size_t taskCount_ = 0U;
  std::size_t nextIndex_ = 0U;
  std::size_t remaining_ = 0U;
  std::uint64_t generation_ = 0U;
  std::exception_ptr error_;
  bool stopping_ = false;
};

inline BoundedWorkerPool& sharedCpuPool() {
  static BoundedWorkerPool pool(4U);
  return pool;
}

}  // namespace otc::upscale
