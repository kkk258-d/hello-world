#!/usr/bin/env python3
"""使用百炼 Qwen-Audio-TTS 合成语音。

API Key 只从环境变量 DASHSCOPE_API_KEY 读取，不写入项目文件。
"""

from __future__ import annotations

import argparse
import json
import os
import struct
import sys
import urllib.error
import urllib.request
import wave
from pathlib import Path

TTS_DIR = Path(__file__).resolve().parent
OPTIONAL_INPUT_FIELDS = (
    "format",
    "sample_rate",
    "volume",
    "rate",
    "pitch",
    "language_hints",
    "instruction",
    "enable_ssml",
    "hot_fix",
    "enable_aigc_tag",
    "enable_llm_tn",
    "enable_markdown_filter",
)


def instruction_units(text: str) -> int:
    """按控制台口径估算指令长度：汉字计 2，其余字符计 1。"""
    return sum(
        2 if ("\u3400" <= char <= "\u4dbf" or "\u4e00" <= char <= "\u9fff") else 1
        for char in text
    )


def build_endpoint(config: dict) -> str:
    endpoint = os.environ.get("DASHSCOPE_TTS_ENDPOINT", "").strip()
    if not endpoint:
        endpoint = str(config.get("endpoint", "")).strip()
    if endpoint:
        return endpoint

    workspace = os.environ.get("DASHSCOPE_WORKSPACE", "").strip()
    region = str(config.get("region", "cn-beijing")).strip()
    if workspace:
        return (
            f"https://{workspace}.{region}.maas.aliyuncs.com"
            "/api/v1/services/audio/tts/SpeechSynthesizer"
        )

    host = "dashscope-intl.aliyuncs.com" if region == "ap-southeast-1" else "dashscope.aliyuncs.com"
    return f"https://{host}/api/v1/services/audio/tts/SpeechSynthesizer"


def build_payload(config: dict) -> tuple[dict, str]:
    text_path = (TTS_DIR / str(config["text_file"])).resolve()
    text = text_path.read_text(encoding="utf-8").strip()

    instruction = str(config.get("instruction", "")).strip()
    if instruction:
        units = instruction_units(instruction)
        if units > 100:
            raise ValueError(f"instruction 估算长度为 {units}，超过接口上限 100。")

    input_data = {
        "text": text,
        "voice": config["voice"],
    }
    for key in OPTIONAL_INPUT_FIELDS:
        if key in config:
            input_data[key] = config[key]

    return {"model": config["model"], "input": input_data}, text


def read_json_response(response) -> dict:
    raw = response.read()
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"服务返回的不是有效 JSON：{raw[:200]!r}") from exc


def normalize_wav_header(audio: bytes) -> bytes:
    """修正部分服务返回的 WAV 头中过大的 RIFF/data 长度字段。"""
    if len(audio) < 44 or audio[:4] != b"RIFF" or audio[8:12] != b"WAVE":
        return audio

    buffer = bytearray(audio)
    position = 12
    while position + 8 <= len(buffer):
        chunk_id = bytes(buffer[position : position + 4])
        chunk_size = struct.unpack_from("<I", buffer, position + 4)[0]
        if chunk_id == b"data":
            actual_size = len(buffer) - position - 8
            struct.pack_into("<I", buffer, position + 4, actual_size)
            struct.pack_into("<I", buffer, 4, len(buffer) - 8)
            return bytes(buffer)
        next_position = position + 8 + chunk_size + (chunk_size & 1)
        if chunk_size > len(buffer) or next_position <= position:
            break
        position = next_position
    return audio


def download_audio(url: str, destination: Path, timeout: int) -> bytes:
    request = urllib.request.Request(url, method="GET")
    with urllib.request.urlopen(request, timeout=timeout) as response:
        audio = response.read()
    if not audio:
        raise RuntimeError("下载到的音频为空。")
    if destination.suffix.lower() == ".wav":
        if not audio.startswith(b"RIFF"):
            raise RuntimeError("下载内容不是有效的 WAV 文件。")
        audio = normalize_wav_header(audio)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(audio)
    return audio


def wav_duration_seconds(path: Path) -> float | None:
    if path.suffix.lower() != ".wav":
        return None
    try:
        with wave.open(str(path), "rb") as wav_file:
            return wav_file.getnframes() / float(wav_file.getframerate())
    except (wave.Error, OSError):
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="使用 qwen-audio-3.1-tts-plus 合成一段语音。")
    parser.add_argument("--config", type=Path, default=TTS_DIR / "config.json")
    parser.add_argument("--output", type=Path, default=None, help="输出音频路径；默认写入 tts/output/。")
    parser.add_argument("--timeout", type=int, default=180, help="单次 HTTP 请求超时秒数。")
    parser.add_argument("--dry-run", action="store_true", help="只打印请求配置，不发送请求。")
    args = parser.parse_args()

    config = json.loads(args.config.read_text(encoding="utf-8"))
    payload, _ = build_payload(config)
    endpoint = build_endpoint(config)

    output_path = args.output or (TTS_DIR / "output" / str(config.get("output_file", "output.wav")))
    output_path = output_path.expanduser().resolve()

    if args.dry_run:
        print(json.dumps({"endpoint": endpoint, "payload": payload, "output": str(output_path)}, ensure_ascii=False, indent=2))
        return 0

    api_key = os.environ.get("DASHSCOPE_API_KEY", "").strip()
    if not api_key:
        print("错误：请先设置 DASHSCOPE_API_KEY 环境变量。", file=sys.stderr)
        return 2

    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        endpoint,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )

    try:
        with urllib.request.urlopen(request, timeout=args.timeout) as response:
            result = read_json_response(response)
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace").replace(api_key, "[REDACTED]")
        print(f"API 请求失败（HTTP {exc.code}）：{detail}", file=sys.stderr)
        return 3
    except Exception as exc:
        print(f"API 请求失败：{exc}", file=sys.stderr)
        return 3

    audio = result.get("output", {}).get("audio", {})
    audio_url = audio.get("url")
    if not audio_url:
        print(f"服务未返回音频地址：{json.dumps(result, ensure_ascii=False)}", file=sys.stderr)
        return 4

    try:
        audio_bytes = download_audio(audio_url, output_path, args.timeout)
    except Exception as exc:
        print(f"下载音频失败：{exc}", file=sys.stderr)
        return 5

    usage = result.get("usage", {})
    duration = wav_duration_seconds(output_path)
    print(f"Audio saved: {output_path}")
    print(f"File size: {len(audio_bytes)} bytes")
    if duration is not None:
        print(f"Duration: {duration:.1f} seconds")
    print(f"Model: {payload['model']}")
    print(f"Voice: {payload['input']['voice']}")
    print(f"request_id: {result.get('request_id', '')}")
    print(f"finish_reason: {result.get('output', {}).get('finish_reason', '')}")
    print(f"Billed characters: {usage.get('characters', '')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
