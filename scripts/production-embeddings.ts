export const productionBoard = "/data/memories.sqlite";
export const productionModel = "/data/jina-v5-nano-matching-a75863a1";
export const revision = "a75863a1a1ada69eda80f20ae26b5f40b4a823bc";
export const assets = {
  "tokenizer.json": "98d4a1d32152d6cedf85b5e88f3b205106dca1fe72aaab34e0ac13c238421069",
  "onnx/model.onnx": "ad8244eea593ae8488cfd821a7d573aa51a350bc817702d6da99f3bccab24f49",
  "onnx/model.onnx_data": "9ac577a3dd538a8b444e483eef36e3cc254dbc02fae86a6e542a3456dcccfed9",
};

// Require Coolify's own runtime identity in addition to operator-supplied variables:
// a preview can inherit production settings, but runs as pull/N/head in a -pr-N container.
export function isProductionBoard() {
  const { DATABASE_PATH, DATABASE_PREVIEW, COOLIFY_BRANCH, COOLIFY_CONTAINER_NAME } = process.env;
  return (
    DATABASE_PATH === productionBoard &&
    DATABASE_PREVIEW === "false" &&
    COOLIFY_BRANCH === "main" &&
    !!COOLIFY_CONTAINER_NAME &&
    !/-pr-\d+$/.test(COOLIFY_CONTAINER_NAME)
  );
}
