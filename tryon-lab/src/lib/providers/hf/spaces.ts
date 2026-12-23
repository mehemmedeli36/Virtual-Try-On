import type { Category } from "../../domain";
import type { GradioFileData } from "./gradio-client";

/**
 * Free try-on models running as Hugging Face Spaces (ZeroGPU).
 * Inputs come from each space's app.py (checked December 2026). If a space changes its
 * interface, fix it here only.
 *
 * Not included: Kolors Virtual Try-On (its API is closed: api_name=False, api_open=False).
 */
export interface HfSpaceDef {
  id: string;
  label: string;
  description: string;
  /** Space id on huggingface.co, for links and docs. */
  spaceId: string;
  baseUrl: string;
  apiPrefix: "" | "/gradio_api";
  apiName: string;
  supportedCategories: readonly Category[];
  buildData(person: GradioFileData, garment: GradioFileData, category: Category): unknown[];
  /** Which output holds the result image. */
  resultIndex: number;
}

export const IDM_GARMENT_DESCRIPTION: Record<Category, string> = {
  top: "a top",
  bottom: "a pair of trousers",
  full: "a dress",
};

/** Leffa: VITON-HD model is for upper body only; DressCode covers lower body and dresses. */
export const LEFFA_SETTINGS: Record<Category, { modelType: string; garmentType: string }> = {
  top: { modelType: "viton_hd", garmentType: "upper_body" },
  bottom: { modelType: "dress_code", garmentType: "lower_body" },
  full: { modelType: "dress_code", garmentType: "dresses" },
};

export const HF_SPACES: readonly HfSpaceDef[] = [
  {
    id: "hf-idm-vton",
    label: "IDM-VTON (pulsuz)",
    description: "Hugging Face, pulsuz GPU. Yalnız üst geyim. Növbə ola bilər.",
    spaceId: "yisol/IDM-VTON",
    baseUrl: "https://yisol-idm-vton.hf.space",
    apiPrefix: "", // Gradio 4.24
    apiName: "tryon",
    supportedCategories: ["top"],
    // start_tryon(dict, garm_img, garment_des, is_checked, is_checked_crop, denoise_steps, seed)
    buildData: (person, garment, category) => [
      { background: person, layers: [], composite: null },
      garment,
      IDM_GARMENT_DESCRIPTION[category],
      true, // auto mask
      true, // auto crop & resize (needed for full-body photos)
      30,
      42,
    ],
    resultIndex: 0,
  },
  {
    id: "hf-leffa",
    label: "Leffa (pulsuz)",
    description: "Hugging Face, pulsuz GPU. Üst, alt geyim və don. Növbə ola bilər.",
    spaceId: "franciszzj/Leffa",
    baseUrl: "https://franciszzj-leffa.hf.space",
    apiPrefix: "/gradio_api", // Gradio 5
    apiName: "leffa_predict_vt",
    supportedCategories: ["top", "bottom", "full"],
    // leffa_predict_vt(src_image_path, ref_image_path, ref_acceleration, step, scale, seed, vt_model_type, vt_garment_type, vt_repaint)
    buildData: (person, garment, category) => [
      person,
      garment,
      false,
      30,
      2.5,
      42,
      LEFFA_SETTINGS[category].modelType,
      LEFFA_SETTINGS[category].garmentType,
      false,
    ],
    resultIndex: 0,
  },
];
