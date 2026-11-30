"""Unit tests for ACE-Step 1.5 ComfyUI API workflow builder."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

from workflow_builder import build_acestep_workflow, normalize_keyscale, normalize_language


class WorkflowBuilderTest(unittest.TestCase):
    def test_normalizes_keyscale_case_and_shorthand(self) -> None:
        self.assertEqual(normalize_keyscale("C Major"), "C major")
        self.assertEqual(normalize_keyscale("em"), "E minor")
        self.assertEqual(normalize_keyscale("F# minor"), "F# minor")
        self.assertEqual(normalize_keyscale("invalid-key"), "C major")

    def test_normalizes_language_with_fallback(self) -> None:
        self.assertEqual(normalize_language("ZH"), "zh")
        self.assertEqual(normalize_language("en"), "en")
        self.assertEqual(normalize_language("xx"), "zh")

    def test_injects_song_parameters_into_official_nodes(self) -> None:
        wf = build_acestep_workflow(
            tags="warm folk ballad, acoustic guitar",
            lyrics="[Verse 1]\n测试歌词",
            bpm=96,
            duration=75.0,
            keyscale="G Major",
            language="zh",
            seed=1234,
            steps=10,
            filename_prefix="audio/test_song",
        )
        self.assertEqual(wf["94"]["inputs"]["tags"], "warm folk ballad, acoustic guitar")
        self.assertEqual(wf["94"]["inputs"]["keyscale"], "G major")
        self.assertEqual(wf["94"]["inputs"]["bpm"], 96)
        self.assertEqual(wf["94"]["inputs"]["duration"], 75.0)
        self.assertEqual(wf["98"]["inputs"]["seconds"], 75.0)
        self.assertEqual(wf["3"]["inputs"]["seed"], 1234)
        self.assertEqual(wf["3"]["inputs"]["steps"], 10)
        self.assertEqual(wf["104"]["inputs"]["filename_prefix"], "audio/test_song")

    def test_injects_cfg_lm_cfg_shift_and_sampler(self) -> None:
        wf = build_acestep_workflow(
            tags="studio ballad",
            lyrics="[Verse]\n测试",
            steps=24,
            cfg=3.5,
            lm_cfg_scale=2.5,
            shift=3.2,
            sampler_name="dpmpp_2m_sde",
            scheduler="karras",
        )
        self.assertEqual(wf["3"]["inputs"]["steps"], 24)
        self.assertEqual(wf["3"]["inputs"]["cfg"], 3.5)
        self.assertEqual(wf["3"]["inputs"]["sampler_name"], "dpmpp_2m_sde")
        self.assertEqual(wf["3"]["inputs"]["scheduler"], "karras")
        self.assertEqual(wf["94"]["inputs"]["cfg_scale"], 2.5)
        self.assertEqual(wf["78"]["inputs"]["shift"], 3.2)

    def test_switches_to_lossless_flac_save_node(self) -> None:
        wf = build_acestep_workflow(
            tags="studio ballad",
            lyrics="[Verse]\n测试",
            audio_format="flac",
            filename_prefix="audio/lossless_test",
        )
        self.assertEqual(wf["104"]["class_type"], "SaveAudio")
        self.assertEqual(wf["104"]["inputs"]["filename_prefix"], "audio/lossless_test")
        self.assertEqual(wf["104"]["inputs"]["audio"], ["18", 0])

    def test_builds_xl_sft_split_workflow(self) -> None:
        wf = build_acestep_workflow(
            tags="studio ballad",
            lyrics="[Verse]\n测试",
            model_tier="xl-sft",
            steps=50,
            cfg=7.0,
            audio_format="flac",
            filename_prefix="audio/xl_sft_test",
        )
        self.assertEqual(wf["201"]["class_type"], "UNETLoader")
        self.assertEqual(wf["201"]["inputs"]["unet_name"], "acestep_v1.5_xl_sft_bf16.safetensors")
        self.assertEqual(wf["202"]["class_type"], "DualCLIPLoader")
        self.assertEqual(wf["202"]["inputs"]["clip_name1"], "qwen_0.6b_ace15.safetensors")
        self.assertEqual(wf["202"]["inputs"]["clip_name2"], "qwen_4b_ace15.safetensors")
        self.assertEqual(wf["203"]["class_type"], "VAELoader")
        self.assertEqual(wf["203"]["inputs"]["vae_name"], "ace_1.5_vae.safetensors")
        self.assertEqual(wf["3"]["inputs"]["steps"], 50)
        self.assertEqual(wf["3"]["inputs"]["cfg"], 7.0)
        self.assertEqual(wf["104"]["class_type"], "SaveAudio")


if __name__ == "__main__":
    unittest.main()
