#!/usr/bin/env python3
"""
Runs tools/simulate-endless-feed.py unchanged where confluent_kafka cannot load.

On the dev machine App Control blocks confluent_kafka's native `cimpl` DLL (see the memory note
dev-machine-quirks). This stubs the module before the feed imports it: Producer.produce() buffers
each record, and flush() sends the buffer in one `kafka-console-producer.sh` call inside the
`skp-kafka` container, with the record's headers (`execution-id:<uuid>` TAB value). That is the same
record the real producer sends. Consumer and TopicPartition are only for the wipe's lag probe; run
the feed with --no-wipe.

    python src/Acto/scripts/feed-shim.py [the feed's own flags]
"""

import importlib.util
import subprocess
import sys
import types
from pathlib import Path

KAFKA_CONTAINER = "skp-kafka"
CONSOLE_PRODUCER = "/opt/kafka/bin/kafka-console-producer.sh"


class Producer:
    def __init__(self, config):
        self._topic_lines = {}

    def produce(self, topic, value, headers=(), on_delivery=None):
        head = ",".join(f"{k}:{v.decode('utf-8') if isinstance(v, bytes) else v}" for k, v in headers)
        line = f"{head}\t{value.decode('utf-8') if isinstance(value, bytes) else value}"
        self._topic_lines.setdefault(topic, []).append((line, on_delivery))

    def flush(self, timeout=None):
        for topic, lines in self._topic_lines.items():
            body = "".join(line + "\n" for line, _ in lines).encode("utf-8")
            result = subprocess.run(
                ["docker", "exec", "-i", KAFKA_CONTAINER, CONSOLE_PRODUCER, "--bootstrap-server", "localhost:9092",
                 "--topic", topic, "--property", "parse.headers=true"],
                input=body, capture_output=True, timeout=timeout or 60,
            )
            err = None if result.returncode == 0 else result.stderr.decode("utf-8", "replace").strip() or "producer failed"
            for _, cb in lines:
                if cb is not None:
                    cb(err, None)
        self._topic_lines = {}
        return 0


def _no_wipe(*_a, **_k):
    raise SystemExit("feed-shim: the wipe's lag probe needs the real confluent_kafka; run the feed with --no-wipe")


stub = types.ModuleType("confluent_kafka")
stub.Producer = Producer
stub.Consumer = _no_wipe
stub.TopicPartition = _no_wipe
sys.modules["confluent_kafka"] = stub

feed_path = Path(__file__).resolve().parents[3] / "tools" / "simulate-endless-feed.py"
spec = importlib.util.spec_from_file_location("simulate_endless_feed", feed_path)
feed = importlib.util.module_from_spec(spec)
sys.argv[0] = str(feed_path)
spec.loader.exec_module(feed)
sys.exit(feed.main())
