"""Local ONNX text matching. One process per index update, one unpadded card at a time."""

import json
from pathlib import Path
import sys

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


root = Path(sys.argv[1])
tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
tokenizer.no_padding()
production = sys.argv[2:] == ["--production"]
tokenizer.enable_truncation(max_length=2048 if production else 8192)
options = ort.SessionOptions()
if production:
    # Don't create a thread per physical host core on a shared server.
    options.intra_op_num_threads = 2
    options.enable_cpu_mem_arena = False
model = ort.InferenceSession(root / "onnx/model.onnx", options, providers=["CPUExecutionProvider"])


def embed(text):
    tokens = tokenizer.encode("Document: " + text)
    inputs = {
        "input_ids": np.array([tokens.ids], dtype=np.int64),
        "attention_mask": np.array([tokens.attention_mask], dtype=np.int64),
    }
    (hidden,) = model.run(["last_hidden_state"], inputs)
    return hidden[0, -1].tolist()


json.dump([embed(text) for text in json.load(sys.stdin)], sys.stdout, allow_nan=False)
