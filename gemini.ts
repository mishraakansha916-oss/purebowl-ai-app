import { GoogleGenAI } from '@google/genai';
import type {
  AnalysisReport,
  ComparisonSummary,
  ProductCategoryType,
  ProductInput,
  ScanLookupResult,
} from '../src/types/purebowl.ts';

const MODEL_NAME = 'gemini-helium';

const DISCLAIMER_TEXT =
  'PureBowl AI provides AI-assisted educational ingredient analysis based only on the information supplied or retrieved. It is not a medical, pediatric, veterinary, or official regulatory certification. Always check the physical product label and consult a qualified pediatrician or veterinarian for individual health and dietary decisions.';

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      timeout: 30000,
    },
  });
}

function getErrorStatus(err: unknown): number | null {
  if (typeof err !== 'object' || err === null) return null;
  const candidate = (err as { status?: unknown; statusCode?: unknown }).status ??
    (err as { statusCode?: unknown }).statusCode;
  return typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : null;
}

async function callWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const status = getErrorStatus(err);
      const msg = err instanceof Error ? err.message : String(err);
      const isNonRetryableStatus = status === 400 || status === 401 || status === 403 || status === 404;
      const isRetryableStatus = status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
      const isRetryableMsg =
        /429|500|502|503|504|timeout|ETIMEDOUT|ECONNRESET|temporar/i.test(msg) &&
        !/API_KEY_INVALID|PERMISSION_DENIED|INVALID_ARGUMENT/i.test(msg);
      const isRetryable = !isNonRetryableStatus && (isRetryableStatus || isRetryableMsg);
      if (!isRetryable || attempt === maxRetries) {
        throw err;
      }
      const delay = 700 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

function cleanText(value: unknown, fallback = '', maxLen = 2000): string {
  if (typeof value !== 'string') return fallback;
  // Strip C0/C1 control characters except newlines and tabs
  const stripped = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return (stripped || fallback).slice(0, maxLen);
}

function cleanStringArray(value: unknown, maxItems = 40): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => cleanText(entry, '', 600))
    .filter((s) => s.length > 0)
    .slice(0, maxItems);
}

function cleanFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function safeParseJson<T>(rawText: string | undefined, fallbackError: string): T {
  if (!rawText || !rawText.trim()) {
    throw new Error(fallbackError);
  }
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Attempt extracting outermost JSON object if stray prose surrounds it
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
    }
    throw new Error(fallbackError);
  }
}

export async function extractPackagingImage(
  base64Data: string,
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp',
  categoryType: ProductCategoryType
): Promise<ScanLookupResult> {
  const ai = getClient();

  const schema = {
    type: 'object',
    properties: {
      readable: { type: 'boolean' },
      productName: { type: 'string' },
      brand: { type: 'string' },
      barcode: { type: 'string' },
      servingSize: { type: 'string' },
      ingredientsText: { type: 'string' },
      nutritionText: { type: 'string' },
      energy: { type: 'string' },
      totalSugar: { type: 'string' },
      addedSugar: { type: 'string' },
      protein: { type: 'string' },
      totalFat: { type: 'string' },
      sodium: { type: 'string' },
      fibre: { type: 'string' },
      confidence: { type: 'string' },
      warnings: { type: 'array', items: { type: 'string' } },
    },
    required: [
      'readable',
      'productName',
      'brand',
      'ingredientsText',
      'nutritionText',
      'confidence',
      'warnings',
    ],
  };

  const systemInstruction = `You are a meticulous food-label OCR extractor for PureBowl AI (Indian packaged ${
    categoryType === 'infant' ? 'infant and baby food' : 'pet food'
  } products).
Extract ONLY text that is actually visible and legible in the provided photograph.
Rules:
- NEVER invent, guess, autocomplete, or fabricate ingredients, brand names, barcodes, or nutritional numbers that are not clearly visible.
- Leave any unreadable or absent field as an empty string "".
- If the image is blurry, cropped, too dark, or does not show a food package, set readable: false and explain clearly in warnings.
- Preserve exact ingredient spelling and order from the pack, including INS/E-numbers if visible.
- Keep notes concise and factual.`;

  const interaction = await callWithRetry(() =>
    ai.interactions.create({
      model: MODEL_NAME,
      system_instruction: systemInstruction,
      input: [
        {
          type: 'image',
          mime_type: mimeType,
          data: base64Data,
        },
        {
          type: 'text',
          text: 'Extract all visible product name, brand, barcode, serving size, exact ingredients list, and nutritional facts from this packaging image. Return empty strings for anything not visibly readable.',
        },
      ],
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema,
      },
      generation_config: { thinking_level: 'low' },
      store: false,
    })
  );

  const extracted = safeParseJson<Record<string, unknown>>(
    interaction.output_text,
    'OCR extraction returned an empty response.'
  );

  const warnings = cleanStringArray(extracted.warnings, 12);
  const productName = cleanText(extracted.productName, '', 200);
  const brand = cleanText(extracted.brand, '', 160);
  const barcode = cleanText(extracted.barcode, '', 40).replace(/\D/g, '');
  const servingSize = cleanText(extracted.servingSize, '', 80);
  const ingredientsText = cleanText(extracted.ingredientsText, '', 6000);
  const nutritionText = cleanText(extracted.nutritionText, '', 4000);
  const confidence = cleanText(extracted.confidence, 'Medium', 40);
  const readable = Boolean(extracted.readable);

  if (!readable && !ingredientsText && !productName) {
    return {
      found: false,
      source: 'image_ocr',
      message:
        warnings[0] ||
        'The uploaded image could not be reliably read. Please upload a clearer, well-lit close-up of the ingredient list and nutrition table, or enter the details manually.',
      product: {
        extractionWarnings: warnings,
      },
    };
  }

  return {
    found: true,
    barcode: barcode || undefined,
    source: 'image_ocr',
    message:
      'Text extracted from your packaging photo. Please review and correct any OCR typos against the physical pack before starting analysis.',
    product: {
      productName,
      brand,
      barcode,
      servingSize,
      ingredientsText,
      nutritionText,
      source: 'image_ocr',
      confidence,
      extractionWarnings: warnings,
      nutritionFacts: {
        energy: cleanText(extracted.energy, '', 60) || undefined,
        totalSugar: cleanText(extracted.totalSugar, '', 60) || undefined,
        addedSugar: cleanText(extracted.addedSugar, '', 60) || undefined,
        protein: cleanText(extracted.protein, '', 60) || undefined,
        totalFat: cleanText(extracted.totalFat, '', 60) || undefined,
        sodium: cleanText(extracted.sodium, '', 60) || undefined,
        fibre: cleanText(extracted.fibre, '', 60) || undefined,
      },
    },
  };
}

function getScoreLabel(score: number | null): string {
  if (score === null || !Number.isFinite(score)) {
    return 'Insufficient Information for Reliable Assessment';
  }
  if (score >= 80) return 'Good Ingredient Profile';
  if (score >= 60) return 'Generally Acceptable, Some Ingredients Need Attention';
  if (score >= 40) return 'Caution – Review Ingredients Carefully';
  return 'Significant Concerns Identified';
}

export async function analyzeProductIngredients(product: ProductInput): Promise<AnalysisReport> {
  const ai = getClient();

  const schema = {
    type: 'object',
    properties: {
      assessmentStatus: {
        type: 'string',
        enum: ['Complete', 'Insufficient Information for Reliable Assessment'],
      },
      overallScore: { type: 'integer' },
      scoreExplanation: { type: 'string' },
      scoreBreakdown: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            factor: { type: 'string' },
            impact: { type: 'string' },
            summary: { type: 'string' },
          },
          required: ['factor', 'impact', 'summary'],
        },
      },
      executiveSummary: { type: 'string' },
      keyMetrics: {
        type: 'object',
        properties: {
          addedSugarAssessment: { type: 'string' },
          preservativeAssessment: { type: 'string' },
          allergenSummary: { type: 'string' },
          ageOrSpeciesSuitability: { type: 'string' },
          nutritionalQuality: { type: 'string' },
          ingredientTransparency: { type: 'string' },
        },
        required: [
          'addedSugarAssessment',
          'preservativeAssessment',
          'allergenSummary',
          'ageOrSpeciesSuitability',
          'nutritionalQuality',
          'ingredientTransparency',
        ],
      },
      identifiedAllergens: { type: 'array', items: { type: 'string' } },
      importantWarnings: { type: 'array', items: { type: 'string' } },
      missingInformation: { type: 'array', items: { type: 'string' } },
      ingredients: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            category: { type: 'string' },
            purpose: { type: 'string' },
            classification: {
              type: 'string',
              enum: [
                'Generally Acceptable',
                'Requires Attention',
                'Potential Concern',
                'Cannot Determine',
              ],
            },
            explanation: { type: 'string' },
            concerns: { type: 'string' },
          },
          required: ['name', 'category', 'purpose', 'classification', 'explanation'],
        },
      },
      nutritionalAnalysis: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            value: { type: 'string' },
            numericValue: { type: 'number' },
            unit: { type: 'string' },
            status: {
              type: 'string',
              enum: ['declared', 'estimated', 'unavailable'],
            },
            notes: { type: 'string' },
          },
          required: ['label', 'value', 'status'],
        },
      },
      risks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            severity: { type: 'string', enum: ['High', 'Moderate', 'Info'] },
            category: { type: 'string' },
            detail: { type: 'string' },
          },
          required: ['title', 'severity', 'category', 'detail'],
        },
      },
      benchmarks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            authority: { type: 'string' },
            type: { type: 'string', enum: ['Legal Requirement', 'Voluntary Guideline'] },
            applicability: { type: 'string' },
            status: {
              type: 'string',
              enum: [
                'Aligned with available info',
                'Needs Verification',
                'Potential Deviation',
                'Insufficient Data',
              ],
            },
            observation: { type: 'string' },
          },
          required: ['authority', 'type', 'applicability', 'status', 'observation'],
        },
      },
      recommendations: {
        type: 'object',
        properties: {
          attentionPoints: { type: 'array', items: { type: 'string' } },
          investigateFurther: { type: 'array', items: { type: 'string' } },
          suitabilityVerdict: { type: 'string' },
          purchaseChecklist: { type: 'array', items: { type: 'string' } },
          professionalAdviceNote: { type: 'string' },
        },
        required: [
          'attentionPoints',
          'investigateFurther',
          'suitabilityVerdict',
          'purchaseChecklist',
          'professionalAdviceNote',
        ],
      },
    },
    required: [
      'assessmentStatus',
      'overallScore',
      'scoreExplanation',
      'scoreBreakdown',
      'executiveSummary',
      'keyMetrics',
      'identifiedAllergens',
      'importantWarnings',
      'missingInformation',
      'ingredients',
      'nutritionalAnalysis',
      'risks',
      'benchmarks',
      'recommendations',
    ],
  };

  const isInfant = product.categoryType === 'infant';

  const systemInstruction = isInfant
    ? `You are PureBowl AI's Pediatric & Infant Nutrition Safety Analyst serving Indian parents and caregivers.
STRICT DOMAIN ISOLATION: Evaluate this product EXCLUSIVELY under human infant and young child nutrition standards. NEVER apply veterinary or pet food standards.

Evaluate ALL 10 infant criteria using ONLY the exact ingredients and nutritional info supplied:
1. Added sugar content (sucrose, glucose, maltodextrin, corn syrup solids, jaggery, honey, fruit juice concentrate). Note honey is a severe infant botulism hazard for infants under 12 months.
2. Artificial sweeteners (aspartame, sucralose, acesulfame-K, saccharin, sorbitol, stevia).
3. Preservatives (benzoates, sorbates, sulfites, etc. — explain function & evidence; do NOT automatically label every vitamin/antioxidant like mixed tocopherols or ascorbic acid as harmful).
4. Artificial colours and flavours (synthetic dyes, vanillin, ethyl vanillin, unspecified "nature-identical flavouring").
5. Sodium content relative to infant renal capacity.
6. Potential allergens (milk, soy, wheat/gluten, peanuts, tree nuts, egg, sesame, fish).
7. Ingredient suitability for the exact selected age group (${product.infantProfile?.ageGroup || 'unspecified'}).
8. Nutritional composition (total sugar, added sugar, protein, fat, sodium, fibre).
9. Potentially concerning additives, emulsifiers, thickeners, or refined oils (palm oil, maltodextrin).
10. Ingredient transparency (vague terms like "edible vegetable oil" or "permitted flavours").

Benchmark ONLY against publicly documented authorities, explicitly distinguishing Legal Requirements vs Voluntary Guidelines:
- FSSAI (India) Foods for Infant Nutrition Regulations (Legal Requirement — do NOT claim official compliance without verified lab data or license review; flag specific items requiring verification).
- WHO Guidance on Infant and Young Child Nutrition (Voluntary Guideline).
- Codex Alimentarius Standards for Infant Formula / Processed Cereal-Based Foods (Voluntary Guideline).
- Age-Appropriate Pediatric Nutrition Guidance (Voluntary Guideline).

NEVER invent regulatory numerical limits, ingredient approvals, missing nutrients, or fake ingredients.
If ingredients are too sparse or vague to reliably assess, set assessmentStatus to "Insufficient Information for Reliable Assessment" and overallScore to -1 (which the server converts to null).
Otherwise assign a transparent score 0–100 reflecting ingredient quality (never claim regulatory certification or "100% safe").
Return crisp, practical, empathetic, evidence-based explanations for Indian parents.`
    : `You are PureBowl AI's Veterinary Nutrition Safety Analyst serving Indian pet owners.
STRICT DOMAIN ISOLATION: Evaluate this product EXCLUSIVELY under veterinary nutrition standards for ${
        product.petProfile?.petType || 'Dog/Cat'
      }. NEVER apply human infant nutrition standards.

Evaluate ALL 10 pet food criteria using ONLY the exact ingredients and nutritional info supplied:
1. Protein sources and quality indicators (named animal meat/meal vs generic "meat and animal derivatives" or heavy plant-protein fillers; obligate carnivore taurine considerations for cats).
2. Fat content & fat sources (named fats vs generic "animal fat", omega fatty acids).
3. Added sugars and sweeteners (cane sugar, caramel, corn syrup, propylene glycol, and especially xylitol which is acutely toxic to dogs!).
4. Artificial preservatives (BHA, BHT, ethoxyquin vs natural preservatives like mixed tocopherols or rosemary extract — explain function & evidence without automatically condemning every preservative).
5. Artificial colours and flavours (synthetic dyes, unspecified "permitted colours" or "palatability enhancers").
6. Potential allergens & user-specified sensitivities (${product.petProfile?.sensitivities || 'none specified'}).
7. Species-specific ingredient concerns for ${product.petProfile?.petType || 'the selected pet'} (e.g., onion/garlic/raisins/grapes/chocolate/xylitol/propylene glycol in cats/dogs; insufficient taurine/animal protein for cats).
8. Nutritional composition (protein, fat, fibre, moisture, ash/minerals, sugars, sodium).
9. Potentially harmful or low-transparency ingredients for ${product.petProfile?.petType || 'dogs or cats'}.
10. Suitability for the selected pet's life stage (${product.petProfile?.ageGroup || 'unspecified'}) and breed (${product.petProfile?.breed || 'not specified'}).

Benchmark ONLY against publicly documented authorities, explicitly distinguishing Legal Requirements vs Voluntary Guidelines:
- FSSAI / BIS Pet Food Labelling & Applicable Indian Requirements (Legal Requirement / Voluntary where applicable — state when verification is required).
- AAFCO Nutritional Adequacy & Ingredient Definitions (Voluntary Guideline / Industry Standard).
- FEDIAF Nutritional Guidelines for Complete and Complementary Pet Food (Voluntary Guideline).
- Veterinary Nutrition Recommendations (Voluntary Guideline).

NEVER invent regulatory numerical limits, ingredient approvals, missing nutrients, or fake ingredients.
If ingredients are too sparse or vague to reliably assess, set assessmentStatus to "Insufficient Information for Reliable Assessment" and overallScore to -1.
Otherwise assign a transparent score 0–100 reflecting ingredient profile quality (never claim official certification or "100% safe").
Return clear, objective, practical explanations for Indian pet owners.`;

  const profileDetails = isInfant
    ? `Consumer Type: Human Infant / Young Child
Age Group: ${product.infantProfile?.ageGroup || 'Not specified'}
Food Category: ${product.infantProfile?.foodCategory || 'Not specified'}`
    : `Consumer Type: Pet (${product.petProfile?.petType || 'Not specified'})
Life Stage: ${product.petProfile?.ageGroup || 'Not specified'}
Food Category: ${product.petProfile?.foodCategory || 'Not specified'}
Breed: ${product.petProfile?.breed || 'Not specified'}
Known Sensitivities/Allergies: ${product.petProfile?.sensitivities || 'None reported'}`;

  const declaredFacts = product.nutritionFacts
    ? Object.entries(product.nutritionFacts)
        .filter(([, v]) => v && v.trim())
        .map(([k, v]) => `${k}: ${v}`)
        .join('; ')
    : '';

  const userPrompt = `Analyze the following packaged product strictly using the provided data. Do not invent any missing nutrition values or ingredients.

${profileDetails}
Product Name: ${product.productName || 'Not provided'}
Brand: ${product.brand || 'Not provided'}
Barcode: ${product.barcode || 'Not provided'}
Data Source: ${product.source}
Serving Size: ${product.servingSize || 'Not specified'}

EXACT INGREDIENT LIST:
${product.ingredientsText}

NUTRITIONAL INFORMATION PROVIDED:
${product.nutritionText || 'Not provided'}
${declaredFacts ? `Structured Nutrition Values: ${declaredFacts}` : ''}

Instructions for nutritionalAnalysis array:
Always include entries for: Total Sugar, Added Sugar, Protein, Total Fat, Sodium, Fibre${
    isInfant ? '' : ', Moisture, Ash / Minerals'
  }. Mark each strictly as "declared" (if explicitly stated above), "estimated" (only if clearly derivable from salt->sodium or similar, and state so), or "unavailable" (with value "Not declared on label / Not provided").`;

  const interaction = await callWithRetry(() =>
    ai.interactions.create({
      model: MODEL_NAME,
      system_instruction: systemInstruction,
      input: userPrompt,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema,
      },
      generation_config: { thinking_level: 'medium' },
      store: false,
    })
  );

  const parsed = safeParseJson<Record<string, unknown>>(
    interaction.output_text,
    'Analysis response was empty.'
  );

  const rawScore = cleanFiniteNumber(parsed.overallScore);
  const rawStatus = cleanText(parsed.assessmentStatus);
  const isInsufficient =
    rawStatus === 'Insufficient Information for Reliable Assessment' ||
    rawScore === undefined ||
    rawScore < 0;

  const clampedScore = isInsufficient
    ? null
    : Math.max(0, Math.min(100, Math.round(rawScore)));

  const allowedClasses = new Set([
    'Generally Acceptable',
    'Requires Attention',
    'Potential Concern',
    'Cannot Determine',
  ]);
  const allowedNutStatuses = new Set(['declared', 'estimated', 'unavailable']);
  const allowedSeverities = new Set(['High', 'Moderate', 'Info']);
  const allowedBenchTypes = new Set(['Legal Requirement', 'Voluntary Guideline']);
  const allowedBenchStatuses = new Set([
    'Aligned with available info',
    'Needs Verification',
    'Potential Deviation',
    'Insufficient Data',
  ]);

  const rawKeyMetrics =
    parsed.keyMetrics && typeof parsed.keyMetrics === 'object'
      ? (parsed.keyMetrics as Record<string, unknown>)
      : {};

  const keyMetrics: AnalysisReport['keyMetrics'] = {
    addedSugarAssessment: cleanText(
      rawKeyMetrics.addedSugarAssessment,
      'Not determined from supplied data.'
    ),
    preservativeAssessment: cleanText(
      rawKeyMetrics.preservativeAssessment,
      'Not determined from supplied data.'
    ),
    allergenSummary: cleanText(
      rawKeyMetrics.allergenSummary,
      'Verify allergen declarations directly on the physical package.'
    ),
    ageOrSpeciesSuitability: cleanText(
      rawKeyMetrics.ageOrSpeciesSuitability,
      'Insufficient information to verify age or species suitability.'
    ),
    nutritionalQuality: cleanText(
      rawKeyMetrics.nutritionalQuality,
      'Nutritional profile details were incomplete.'
    ),
    ingredientTransparency: cleanText(
      rawKeyMetrics.ingredientTransparency,
      'Verify complete ingredient naming on the physical label.'
    ),
  };

  const scoreBreakdown: AnalysisReport['scoreBreakdown'] = Array.isArray(parsed.scoreBreakdown)
    ? parsed.scoreBreakdown
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          factor: cleanText(item.factor, 'Assessment factor', 160),
          impact: cleanText(item.impact, '—', 80),
          summary: cleanText(item.summary, '', 500),
        }))
        .slice(0, 20)
    : [];

  const ingredients: AnalysisReport['ingredients'] = Array.isArray(parsed.ingredients)
    ? parsed.ingredients
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => {
          const cls = cleanText(item.classification, 'Cannot Determine');
          return {
            name: cleanText(item.name, 'Unnamed ingredient', 200),
            category: cleanText(item.category, 'General', 120),
            purpose: cleanText(item.purpose, 'Purpose not specified', 240),
            classification: (allowedClasses.has(cls)
              ? cls
              : 'Cannot Determine') as AnalysisReport['ingredients'][number]['classification'],
            explanation: cleanText(item.explanation, 'No additional details returned.', 900),
            concerns: cleanText(item.concerns, '', 500) || undefined,
          };
        })
        .slice(0, 80)
    : [];

  // Deduplicate nutrition rows cleanly so duplicate labels never collide in charts
  const seenNutLabels = new Map<string, number>();
  const nutritionalAnalysis: AnalysisReport['nutritionalAnalysis'] = Array.isArray(
    parsed.nutritionalAnalysis
  )
    ? parsed.nutritionalAnalysis
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => {
          const baseLabel = cleanText(item.label, 'Nutrient', 120);
          const normKey = baseLabel.toLowerCase();
          const count = (seenNutLabels.get(normKey) ?? 0) + 1;
          seenNutLabels.set(normKey, count);
          const uniqueLabel = count > 1 ? `${baseLabel} (${count})` : baseLabel;

          const statusRaw = cleanText(item.status, 'unavailable');
          const status = (allowedNutStatuses.has(statusRaw)
            ? statusRaw
            : 'unavailable') as AnalysisReport['nutritionalAnalysis'][number]['status'];
          const numericValue = cleanFiniteNumber(item.numericValue);

          return {
            label: uniqueLabel,
            value: cleanText(
              item.value,
              status === 'unavailable' ? 'Not declared on label / Not provided' : '—',
              120
            ),
            numericValue: status === 'unavailable' ? null : (numericValue ?? null),
            unit: cleanText(item.unit, '', 32) || undefined,
            status,
            notes: cleanText(item.notes, '', 400) || undefined,
          };
        })
        .slice(0, 30)
    : [];

  const risks: AnalysisReport['risks'] = Array.isArray(parsed.risks)
    ? parsed.risks
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => {
          const sev = cleanText(item.severity, 'Info');
          return {
            title: cleanText(item.title, 'Observation', 200),
            severity: (allowedSeverities.has(sev)
              ? sev
              : 'Info') as AnalysisReport['risks'][number]['severity'],
            category: cleanText(item.category, 'General', 120),
            detail: cleanText(item.detail, '', 700),
          };
        })
        .slice(0, 30)
    : [];

  const benchmarks: AnalysisReport['benchmarks'] = Array.isArray(parsed.benchmarks)
    ? parsed.benchmarks
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => {
          const t = cleanText(item.type, 'Voluntary Guideline');
          const s = cleanText(item.status, 'Needs Verification');
          return {
            authority: cleanText(item.authority, 'Reference Standard', 140),
            type: (allowedBenchTypes.has(t)
              ? t
              : 'Voluntary Guideline') as AnalysisReport['benchmarks'][number]['type'],
            applicability: cleanText(item.applicability, 'General reference', 300),
            status: (allowedBenchStatuses.has(s)
              ? s
              : 'Needs Verification') as AnalysisReport['benchmarks'][number]['status'],
            observation: cleanText(item.observation, 'Requires verification against physical pack.', 700),
          };
        })
        .slice(0, 20)
    : [];

  const rawRecs =
    parsed.recommendations && typeof parsed.recommendations === 'object'
      ? (parsed.recommendations as Record<string, unknown>)
      : {};

  const recommendations: AnalysisReport['recommendations'] = {
    attentionPoints: cleanStringArray(rawRecs.attentionPoints, 20),
    investigateFurther: cleanStringArray(rawRecs.investigateFurther, 20),
    suitabilityVerdict: cleanText(
      rawRecs.suitabilityVerdict,
      'Review the declared ingredients carefully before deciding whether this product fits your household.'
    ),
    purchaseChecklist: cleanStringArray(rawRecs.purchaseChecklist, 20),
    professionalAdviceNote: cleanText(
      rawRecs.professionalAdviceNote,
      isInfant
        ? 'Consult your pediatrician before introducing new packaged foods or if your child has allergies.'
        : 'Consult your veterinarian for individualized diet planning, especially for health conditions or allergies.'
    ),
  };

  const productCategory = isInfant
    ? product.infantProfile?.foodCategory || 'Packaged baby food'
    : product.petProfile?.foodCategory || 'Packaged pet food';

  const intendedConsumer = isInfant
    ? `Infant / Child (${product.infantProfile?.ageGroup || 'Unspecified age'})`
    : `${product.petProfile?.petType || 'Pet'} (${product.petProfile?.ageGroup || 'Unspecified stage'})`;

  const sourceLabel =
    product.source === 'barcode'
      ? 'Open Food Facts Barcode Lookup (User-verified)'
      : product.source === 'image_ocr'
        ? 'Packaging Photo OCR Extraction'
        : product.source === 'demo'
          ? 'Demonstration Sample (Not a live regulatory record)'
          : 'Manual Entry';

  return {
    id: `rpt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
    isFavorite: false,
    isDemo: Boolean(product.isDemo),
    categoryType: product.categoryType,
    productInfo: {
      productName: cleanText(product.productName, 'Unnamed Product', 200),
      brand: cleanText(product.brand, 'Brand not specified', 160),
      barcode: cleanText(product.barcode, 'Not provided', 40),
      productCategory,
      intendedConsumer,
      ageSuitability: keyMetrics.ageOrSpeciesSuitability,
      ingredientList: cleanText(product.ingredientsText, '', 6000),
      source: sourceLabel,
      servingSize: cleanText(product.servingSize, 'Not declared', 80),
    },
    infantProfile: isInfant ? product.infantProfile : undefined,
    petProfile: !isInfant ? product.petProfile : undefined,
    assessmentStatus: isInsufficient
      ? 'Insufficient Information for Reliable Assessment'
      : 'Complete',
    overallScore: clampedScore,
    scoreLabel: getScoreLabel(clampedScore),
    scoreExplanation: cleanText(
      parsed.scoreExplanation,
      isInsufficient
        ? 'Not enough verified ingredient or nutritional information was available to compute a reliable score.'
        : 'Score reflects the available ingredient profile and nutritional declarations.'
    ),
    scoreBreakdown,
    executiveSummary: cleanText(
      parsed.executiveSummary,
      'Review the ingredient table and nutritional observations below.'
    ),
    keyMetrics,
    identifiedAllergens: cleanStringArray(parsed.identifiedAllergens, 30),
    importantWarnings: cleanStringArray(parsed.importantWarnings, 20),
    missingInformation: cleanStringArray(parsed.missingInformation, 20),
    ingredients,
    nutritionalAnalysis,
    risks,
    benchmarks,
    recommendations,
    disclaimer: DISCLAIMER_TEXT,
  };
}

export async function compareProductsWithAI(
  reports: AnalysisReport[]
): Promise<ComparisonSummary> {
  const ai = getClient();
  const categoryType = reports[0].categoryType;

  const schema = {
    type: 'object',
    properties: {
      headline: { type: 'string' },
      summary: { type: 'string' },
      favorableProductName: { type: 'string' },
      keyDifferences: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            dimension: { type: 'string' },
            observation: { type: 'string' },
          },
          required: ['dimension', 'observation'],
        },
      },
      addedSugarComparison: { type: 'string' },
      preservativeComparison: { type: 'string' },
      allergenComparison: { type: 'string' },
      suitabilityComparison: { type: 'string' },
      warnings: { type: 'array', items: { type: 'string' } },
    },
    required: [
      'headline',
      'summary',
      'favorableProductName',
      'keyDifferences',
      'addedSugarComparison',
      'preservativeComparison',
      'allergenComparison',
      'suitabilityComparison',
      'warnings',
    ],
  };

  const condensed = reports.map((r) => ({
    name: r.productInfo.productName,
    brand: r.productInfo.brand,
    category: r.productInfo.productCategory,
    intendedConsumer: r.productInfo.intendedConsumer,
    score: r.overallScore,
    status: r.assessmentStatus,
    ingredients: r.productInfo.ingredientList,
    keyMetrics: r.keyMetrics,
    allergens: r.identifiedAllergens,
    warnings: r.importantWarnings,
    nutrition: r.nutritionalAnalysis.map((n) => `${n.label}: ${n.value} (${n.status})`),
  }));

  const interaction = await callWithRetry(() =>
    ai.interactions.create({
      model: MODEL_NAME,
      system_instruction: `You are PureBowl AI's comparative nutrition analyst for ${
        categoryType === 'infant' ? 'infant and baby foods (human pediatric standards)' : 'pet foods (veterinary nutrition standards)'
      }.
Compare ONLY the provided products strictly using the available data. Do not invent missing values or claim official safety certification. Clearly explain which product has a more favorable ingredient profile based on the available information, and note where missing data limits comparison.`,
      input: `Compare these ${reports.length} ${categoryType} food products:\n${JSON.stringify(
        condensed,
        null,
        2
      )}`,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema,
      },
      generation_config: { thinking_level: 'low' },
      store: false,
    })
  );

  const parsed = safeParseJson<Record<string, unknown>>(
    interaction.output_text,
    'Comparison response was empty.'
  );

  const keyDifferences: ComparisonSummary['keyDifferences'] = Array.isArray(parsed.keyDifferences)
    ? parsed.keyDifferences
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
        .map((d) => ({
          dimension: cleanText(d.dimension, 'Comparison factor', 160),
          observation: cleanText(d.observation, '', 600),
        }))
        .slice(0, 20)
    : [];

  return {
    categoryType,
    productIds: reports.map((r) => r.id),
    headline: cleanText(parsed.headline, 'Ingredient profile comparison summary', 220),
    summary: cleanText(parsed.summary, 'Review the side-by-side matrix below for details.'),
    favorableProductName: cleanText(parsed.favorableProductName, '', 200) || null,
    keyDifferences,
    addedSugarComparison: cleanText(
      parsed.addedSugarComparison,
      'See individual nutrition tables for declared sugar values.'
    ),
    preservativeComparison: cleanText(
      parsed.preservativeComparison,
      'See individual ingredient lists for preservatives.'
    ),
    allergenComparison: cleanText(
      parsed.allergenComparison,
      'Verify allergen statements directly on each package.'
    ),
    suitabilityComparison: cleanText(
      parsed.suitabilityComparison,
      'Review age or life-stage suitability for each product individually.'
    ),
    warnings: cleanStringArray(parsed.warnings, 20),
    disclaimer: DISCLAIMER_TEXT,
  };
}
