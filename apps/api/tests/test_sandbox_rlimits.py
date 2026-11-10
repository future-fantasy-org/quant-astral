"""沙箱 rlimit 测试：preexec_fn 子进程级验证（CPU/FSIZE 生效、AS/NPROC 尽力而为、极小 AS 变体）。

平台差异说明：macOS 内核不允许把 RLIMIT_AS 从 RLIM_INFINITY 收紧（EINVAL），
因此 AS 断言为弱断言（生效或平台跳过）；极小 AS 变体在支持收紧的平台上验证。
"""
import resource
import subprocess
import sys

import pytest

from app.engine import sandbox_limits

CHILD_CHECK = (
    "import resource\n"
    "cpu = resource.getrlimit(resource.RLIMIT_CPU)[0]\n"
    "fsize = resource.getrlimit(resource.RLIMIT_FSIZE)[0]\n"
    "nproc = resource.getrlimit(resource.RLIMIT_NPROC)[0]\n"
    "asmb = resource.getrlimit(resource.RLIMIT_AS)[0]\n"
    "print(cpu, fsize, nproc, asmb)\n"
)


def test_preexec_applies_limits_in_child():
    preexec = sandbox_limits.make_preexec_fn(sandbox_limits.SKILL_CPU_SECONDS)
    proc = subprocess.run(  # noqa: S603
        [sys.executable, "-c", CHILD_CHECK],
        input="",
        capture_output=True,
        text=True,
        timeout=30,
        preexec_fn=preexec,
    )
    assert proc.returncode == 0, proc.stderr
    cpu, fsize, nproc, asmb = (int(x) for x in proc.stdout.split())
    assert cpu == sandbox_limits.SKILL_CPU_SECONDS
    assert fsize == sandbox_limits.FSIZE_LIMIT_BYTES
    assert nproc == sandbox_limits.NPROC_LIMIT
    # AS 弱断言：macOS 无法收紧自 infinity → 保留原值；Linux 上应为 2GB
    assert asmb in (sandbox_limits.MEMORY_LIMIT_BYTES, resource.RLIM_INFINITY)
    # preexec 可重复用于多个子进程不炸（只在子进程内生效，不污染父进程）
    proc2 = subprocess.run(  # noqa: S603
        [sys.executable, "-c", CHILD_CHECK],
        input="",
        capture_output=True,
        text=True,
        timeout=30,
        preexec_fn=preexec,
    )
    assert proc2.returncode == 0 and proc2.stdout == proc.stdout


def test_tiny_memory_limit_variant_child_cannot_allocate():
    # 平台若不支持 AS 收紧，本变体路径按弱断言跳过（但不能没有该测试路径）
    try:
        resource.setrlimit(
            resource.RLIMIT_AS,
            (32 * 1024 * 1024, 32 * 1024 * 1024),
        )
    except (ValueError, OSError):
        pytest.skip("平台不支持 RLIMIT_AS 收紧（如 macOS），沙箱 AS 限制由容器部署兜底")
    preexec = sandbox_limits.make_preexec_fn(sandbox_limits.BACKTEST_CPU_SECONDS)

    def tiny():
        preexec()
        resource.setrlimit(resource.RLIMIT_AS, (32 * 1024 * 1024, 32 * 1024 * 1024))

    proc = subprocess.run(  # noqa: S603
        [sys.executable, "-c", "x = bytearray(256 * 1024 * 1024)"],
        capture_output=True,
        text=True,
        timeout=30,
        preexec_fn=tiny,
    )
    assert proc.returncode != 0  # MemoryError → 非零退出
