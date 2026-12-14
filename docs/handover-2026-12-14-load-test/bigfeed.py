"""Runs tools/simulate-endless-feed.py with a longer wav (bigger archives). Usage: bigfeed.py <wav-seconds> <feed args...>"""
import sys, types, importlib.util
secs = float(sys.argv.pop(1))
try:
    import confluent_kafka  # noqa
except Exception:
    sys.modules['confluent_kafka'] = types.SimpleNamespace(Consumer=None, Producer=None, TopicPartition=None)
spec = importlib.util.spec_from_file_location("feed", "C:/Users/katan/source/repos/SK_P11/tools/simulate-endless-feed.py")
feed = importlib.util.module_from_spec(spec); spec.loader.exec_module(feed)
feed.DURATION_SECONDS = secs
sys.exit(feed.main())
