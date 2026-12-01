# OpenAI image API notes (Responses API)

Fetched 2026-12-01 from `developers.openai.com` (`.md` variants). Facts quoted/paraphrased from the docs only; nothing below was tested against the live API.

Pages actually retrieved (all HTTP 200): [images-vision](https://developers.openai.com/api/docs/guides/images-vision.md), [image-generation](https://developers.openai.com/api/docs/guides/image-generation.md), [image-cost-calculator](https://developers.openai.com/api/docs/guides/image-cost-calculator.md), [responses/create](https://developers.openai.com/api/reference/resources/responses/methods/create.md) (561 KB — tool schema, `input_image`, usage, error fields), [files/create](https://developers.openai.com/api/reference/resources/files/methods/create.md), plus [llms.txt](https://developers.openai.com/llms.txt) / [api/llms.txt](https://developers.openai.com/api/llms.txt). No 404s.

## 1. Image generation via Responses

Source: https://developers.openai.com/api/reference/resources/responses/methods/create#responses-create-tools and https://developers.openai.com/api/docs/guides/image-generation

```json
POST /v1/responses
{
  "model": "gpt-6.2-astra",
  "input": "Generate an image of gray tabby cat hugging an otter with an orange scarf",
  "tools": [
    {
      "type": "image_generation",
      "model": "gpt-image-2.5-sunburst",
      "quality": "high",
      "size": "1024x1024",
      "background": "auto",
      "output_format": "png",
      "output_compression": 100,
      "moderation": "auto",
      "partial_images": 0,
      "action": "generate",
      "input_image_mask": { "file_id": "file-abc123" }
    }
  ]
}
```

Top-level `model` is a **mainline** model; the image model goes in `tools[].model`. Docs: "With the Responses API, select a supported mainline model at the top level and specify `gpt-image-2.5-sunburst` or `gpt-image-2.5-flare` in the image generation tool's `model` field."

Tool object (`ImageGeneration object { type, action, background, 13 more }`):

| Field | Values / notes |
|---|---|
| `type` | always `"image_generation"` |
| `action` | `"generate" \| "edit" \| "auto"`, default `auto` |
| `background` | `"transparent" \| "opaque" \| "auto"`, default `auto`; `transparent` requires `output_format` `png`/`webp` (preview on `gpt-image-2`, supported on 2.5/2.6) |
| `complexity` | `"low" \| "medium" \| "high"`; planning effort, overrides outer `reasoning.effort`; no separate fee |
| `frame_count` | integer, default 9, min 2, max 16; requires `output_format: "gif"` |
| `frame_duration_ms` | integer, default 200, 20–2000, rounded to 10 ms; requires `gif` |
| `input_fidelity` | `"high" \| "low" \| null`; `gpt-image-1.5` only, `gpt-image-1-mini` low only; "For `gpt-image-2`, omit this parameter" |
| `input_image_mask` | `{ "file_id"?: string, "image_url"?: string }` — `image_url` documented as "Base64-encoded mask image" |
| `model` | see §6; default `gpt-image-2.6-sunburst` |
| `moderation` | `"auto" \| "low"`, default `auto` |
| `output_compression` | integer 0–100, default 100 |
| `output_format` | `"png" \| "webp" \| "jpeg" \| "gif" \| "svg"`, default `png`; GIF disallows `partial_images>0`, mask, custom compression |
| `partial_images` | integer 0–3, default 0 |
| `quality` | `"low" \| "medium" \| "high" \| "xhigh" \| "max" \| "auto"`, default `auto`; `xhigh`/`max` on 2.5/2.6 Sunburst+Flare only |
| `size` | `"1024x1024" \| "1024x1536" \| "1536x1024" \| "auto"`, default `auto`; also arbitrary `"WIDTHxHEIGHT"` for gpt-image-2/2.5/2.6: both sides divisible by 16, ratio 1:3–3:1, >`2560x1440` experimental, max `3840x2160`; total pixels 655,360–8,294,400 |

Response — output item (`ImageGenerationCall object { id, result, status, 9 more }`):

```json
{
  "type": "image_generation_call",
  "id": "ig_123",
  "status": "completed",              // in_progress | completed | generating | failed
  "result": "<base64 image bytes>",   // string or null
  "revised_prompt": "A gray tabby cat hugging an otter ...",
  "action": "generate",               // generate | edit | auto
  "background": "auto",               // transparent | opaque | auto
  "output_format": "png",
  "quality": "high",
  "size": "1536x864",
  "error": null,                      // {code, message, param, type, moderation_details}
  "svg_usage": null                   // {input_tokens, model, output_tokens, reasoning_tokens, total_tokens}
}
```

Usage accounting: `response.usage.image_gen` = `{input_tokens, input_tokens_details:{image_tokens,text_tokens}, output_tokens, total_tokens, cached_tokens?, cached_tokens_details:{cached_image_tokens,cached_text_tokens}?, output_tokens_details:{image_tokens,text_tokens}?}`.

Streaming: `stream: true` + `tools[].partial_images` → events `response.image_generation_call.partial_image` carrying `partial_image_index` and `partial_image_b64`; final image from `response.completed` → `response.output[].result`. Fewer partials than requested may arrive.

## 2. Image editing via Responses

Source: https://developers.openai.com/api/docs/guides/image-generation#edit-images

- Inputs are ordinary `input_image` parts; reference images can be mixed `image_url` (data URL) and `file_id` in one content array.
- Regional edit uses `input_image_mask`; "If you provide multiple input images, the mask will be applied to the first image." Masking is "entirely prompt-based" — the model may not follow the exact mask shape.
- Mask requirements: mask and image "must be of the same format and size (less than 50MB in size)"; mask must contain an alpha channel.
- Mask by file id (`{"file_id": "file-..."}`) or by base64 string (`{"image_url": "<base64>"}`).
- Multi-turn: reuse prior `image_generation_call` in context or `previous_response_id`; `action` forces `generate`/`edit`, `auto` lets the model decide.
- Markup/annotation edits (`markup` field) are documented only for `POST /v1/images/edits` (Images API), not for the Responses tool.

## 3. Vision input

Source: https://developers.openai.com/api/docs/guides/images-vision#giving-a-model-images-as-input

```json
{"role": "user", "content": [
  {"type": "input_text", "text": "what's in this image?"},
  {"type": "input_image", "image_url": "https://example.com/cat.jpg", "detail": "auto"}
]}
```
```json
{"type": "input_image", "image_url": "data:image/jpeg;base64,<BASE64>", "detail": "auto"}
```
```json
{"type": "input_image", "file_id": "file-abc123", "detail": "auto"}
```

`ResponseInputImage`: `detail` (`low|high|auto|original`, default `auto`), `type` (`input_image`), `file_id?` (string|null), `image_url?` (uri — "A fully qualified URL or base64 encoded image in a data URL"), optional `prompt_cache_breakpoint`.

Detail support and resizing (vision models):

| Model family | detail | behavior |
|---|---|---|
| `gpt-6-astra` | low, high, original, auto | low ≤512×512; high ≤2,500 patches, 65,535 px max dim; original keeps size (cap 65,535); auto = original |
| `gpt-5.6-sol/terra/luna` | low, high, original, auto | high ≤2048×2048 **and** 2,500 patches; original cap 65,535 px |
| `gpt-5.5` | low, high, original, auto | high ≤2,500 patches, 2048 px; original ≤10,000 patches, 6000 px |
| `gpt-5.4`, `-mini`, `-nano` | low, high, original, auto | low = 2048 px + 6,144 patches (can exceed `high`); auto = high |
| `gpt-5.2`, `gpt-4.1-mini` | low, high, auto | 2048 px max, 6,144-patch budget; **no `original`** |
| `gpt-5.1`, `gpt-4.1`, `gpt-4o`, `gpt-4o-mini` | low, high, auto | tile-based rules |

Limits: PNG/JPEG/WEBP/non-animated GIF; ≤512 MB total payload per request; ≤1,500 images per request; ≤30,000 patches per image — images exceeding it are **rejected, not resized**. Filenames/metadata are not processed.

## 4. Files API upload (for `file_id`)

Source: https://developers.openai.com/api/reference/resources/files/methods/create

```http
POST https://api.openai.com/v1/files
Content-Type: multipart/form-data

file=@photo.jpg
purpose=vision
expires_after[anchor]=created_at
expires_after[seconds]=2592000
```
```json
{"id": "file-abc123", "object": "file", "bytes": 120000, "created_at": 1677610602,
 "expires_at": 1680202602, "filename": "photo.jpg", "purpose": "vision", "status": "processed"}
```
`purpose` ∈ `assistants|batch|fine-tune|vision|user_data|evals`; `expires_after.seconds` 3600–2592000. Limits: 512 MB per file, 2.5 TB per project, 1,000 uploads/min. Use the returned `id` as `input_image.file_id`.

## 5. Token / cost math documented

Sources: https://developers.openai.com/api/docs/guides/images-vision#calculating-costs , https://developers.openai.com/api/docs/guides/image-cost-calculator , https://developers.openai.com/api/docs/guides/image-generation#calculating-costs

Patch-based (`32×32` px patches, aspect-preserving, never enlarged):
1. `patch_count = ceil(width/32) × ceil(height/32)` after the detail level's pixel-dimension limit.
2. If a patch budget applies: `shrink = sqrt(32²·budget/(w·h))`, then `adjusted = shrink · min(floor(w·shrink/32)/(w·shrink/32), floor(h·shrink/32)/(h·shrink/32))`.
3. `resized_patch_count = ceil(rw/32) × ceil(rh/32)`; >30,000 → request rejected.
4. `image_input_tokens = ceil(patch_count × multiplier)`; multiplier applies to image tokens only, once.

Multipliers: `gpt-6-astra`, `gpt-5.6-*`, `gpt-5.5`, `gpt-5.4`, `gpt-5.2`, `gpt-5-mini` = 1.2; `gpt-4.1-mini` = 1.62; `gpt-5-nano` = 1.5; `gpt-4.1-nano`(2025-04-14) = 2.46; `o4-mini` = 1.72. Worked example (`gpt-6-astra`, high): 1024²→1024 patches→`ceil(1024·1.2)=1229` tokens; 2048²→4096 patches→shrunk to 1600²=2500→3000 tokens; 4096×512→2048→2458. Billing may differ by one token.

Tile-based (legacy models), `detail: high|auto`: fit 2048×2048 (no upscale) → if shortest side >768, scale to 768 and floor the other side → count 512 px squares → `tokens = base + squares × tile`. `detail: low` = base only. Base/tile: `gpt-5.1` 70/140, `gpt-5` 70/140, `gpt-4o`/`gpt-4.1` 85/170, `gpt-4o-mini` 2833/5667, `o1` 75/150.

Image generation money (GPT-Image-2.6 / 2.5, per million tokens): image output **$30**; 2.5 also image input $8, cached image input $2, text input $5, cached text input $1.25. Each streamed partial image adds **100 image output tokens**. Responses requests bill mainline-model tokens *plus* image tokens. Cached input pricing applies only to the Responses tool for gpt-image-2/2.5 (not `/v1/images/edits`) and is not visible in `usage`. SVG: billed for the reference image plus the authoring model's tokens. **No documented per-size/per-quality output-token table** — the docs expose an interactive calculator, so exact per-image cost cannot be computed from prose alone.

## 6. Model id strings (exact, as listed)

- Vision, in the sizing table: `gpt-6-astra`; `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`; `gpt-5.5`; `gpt-5.4`, `gpt-5.4-mini`, `gpt-5.4-nano`; `gpt-5.2`; `gpt-4.1-mini`; `gpt-5.1`, `gpt-4.1`, `gpt-4o`, `gpt-4o-mini`. Deprecated (excluded from calculator): `gpt-5-mini`, `gpt-5-nano`, `gpt-4.1-nano`, `o4-mini`, `o1`, `o1-pro`, `o3`, `gpt-5`, `gpt-image-1`.
- Vision, in code samples: `gpt-6.2-astra`.
- `tools[].model` (12 documented values): `gpt-image-1-mini`, `gpt-image-1.5`, `gpt-image-2`, `gpt-image-2-2026-04-21`, `gpt-image-2.5-sunburst`, `gpt-image-2.5-sunburst-2026-09-08`, `gpt-image-2.5-flare`, `gpt-image-2.5-flare-2026-09-08`, `gpt-image-2.6-sunburst`, `gpt-image-2.6-flare`, `gpt-image-1`, `chatgpt-image-latest`. Default `gpt-image-2.6-sunburst`. `gpt-image-1` "was shut down on October 23, 2026".
- Mainline models usable with the tool: "`gpt-5` and newer models should support the image generation tool" (verify per model page). Mainline model naming in prose: Sunburst/Flare ship in GPT-Image-2.6 and GPT-Image-2.5.

## 7. Errors, safety, limits a UI should surface

Sources: https://developers.openai.com/api/docs/guides/image-generation#limitations , https://developers.openai.com/api/docs/guides/image-generation#handling-blocked-requests-and-other-errors , https://developers.openai.com/api/docs/guides/images-vision#limitations

- `error.type = "image_generation_user_error"` is user-correctable; docs: don't auto-retry without changing prompt/inputs. Use `error.code` as the stable discriminator.
- `error.code = "moderation_blocked"` may carry `error.moderation_details = {"moderation_stage": "input"|"output"|"unknown", "categories": ["harassment", "self-harm", "sexual", "violence", ...]}`. Docs advise a generic end-user message and to keep `categories` for logs/analytics.
- Always log the request ID; retry only transient rate-limit/5xx; never auto-retry quota.
- CAPTCHAs: "For safety reasons, our system blocks the submission of CAPTCHAs."
- GPT Image latency: "Complex prompts may take up to 2 minutes"; weak spots: precise text placement, character/brand consistency, layout-sensitive compositions.
- Vision weaknesses: medical images, non-Latin text, small text, rotated images, graphs, spatial reasoning, panoramic/fisheye, approximate counts, no metadata.
- `safety_identifier` (Images API; ≤128 chars, hashed, `user` deprecated) is recommended, not required.
- Possible gate: API Organization Verification before GPT Image models work.

## 8. Open questions / ambiguous

1. `gpt-6-astra` (size/price tables) vs `gpt-6.2-astra` (every code sample) — which id is actually callable is not stated.
2. SVG: the tool schema accepts `output_format: "svg"`, but the SVG section documents it on `POST /v1/images/generations` and says images-edit doesn't support SVG. Responses-tool SVG support is implied, never demonstrated.
3. `input_image_mask.image_url` is "Base64-encoded mask image" — raw base64 vs `data:` URL is unspecified, and the alpha-channel/same-size rule is stated under Images API edits.
4. No per-size/per-quality output-token table; only a React calculator. A cost estimator must either scrape pricing or hardcode token assumptions.
5. `purpose: "vision"` is documented for vision fine-tuning yet used for plain chat image inputs.
6. Whether `detail` affects `input_image` parts fed to the image_generation tool (vs edited image fidelity) is not stated.
7. Streaming partial-image events appear only in the guide, not in the responses reference event list; exact event payload names (`partial_image_b64`, `partial_image_index`) come from sample code only.
8. "30,000 patches" rejection vs per-model patch budgets: budgets resize silently, the 30k cap rejects — the interaction order is described but easy to implement wrongly.
