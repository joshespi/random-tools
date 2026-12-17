import sys
import types
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import onnx_threads  # noqa: E402


class IntraOpThreadsTest(unittest.TestCase):
    def test_follows_sv_cpus_rounded_down(self):
        self.assertEqual(onnx_threads.intra_op_threads({"SV_CPUS": "2"}), 2)
        self.assertEqual(onnx_threads.intra_op_threads({"SV_CPUS": "1.5", "OMP_NUM_THREADS": "4"}), 1)
        self.assertEqual(onnx_threads.intra_op_threads({"SV_CPUS": "3.9"}), 3)

    def test_at_least_one(self):
        self.assertEqual(onnx_threads.intra_op_threads({"SV_CPUS": "0.5"}), 1)

    def test_falls_back_to_omp_then_two(self):
        self.assertEqual(onnx_threads.intra_op_threads({"SV_CPUS": "", "OMP_NUM_THREADS": "4"}), 4)
        self.assertEqual(onnx_threads.intra_op_threads({}), 2)


class SessionOptionsTest(unittest.TestCase):
    def test_sizes_intra_op_and_pins_inter_op_to_one(self):
        fake = types.SimpleNamespace(SessionOptions=types.SimpleNamespace)
        with mock.patch.dict(sys.modules, {"onnxruntime": fake}):
            options = onnx_threads.session_options({"SV_CPUS": "3"})
        self.assertEqual(options.intra_op_num_threads, 3)
        self.assertEqual(options.inter_op_num_threads, 1)


if __name__ == "__main__":
    unittest.main()
