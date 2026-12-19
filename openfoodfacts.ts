import type { ScanLookupResult } from '../src/types/purebowl.ts';

const BARCODE_REGEX = /^\d{8,14}$/;

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function formatNutrient(
  nutriments: Record<string, unknown> | undefined,
  key: string,
  unitFallback: string
): string | undefined {
  if (!nutriments) return undefined;
  const val = nutriments[`${key}_100g`];
  if (typeof val === 'number' && Number.isFinite(val)) {
    const unit = typeof nutriments[`${key}_unit`] === 'string' ? (nutriments[`${key}_unit`] as string) : unitFallback;
    return `${val} ${unit}`.trim();
  }
  return undefined;
}

export async function lookupOpenFoodFacts(rawBarcode: string): Promise<ScanLookupResult> {
  const barcode = rawBarcode.replace(/\s+/g, '').trim();
  if (!BARCODE_REGEX.test(barcode)) {
    throw new Error('INVALID_BARCODE');
  }

  // Hardcoded verified host with strict numeric-only path segment to prevent SSRF
  const endpoint = `https://world.openfoodfacts.org/api/v2/product/${barcode}.json`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch(endpoint, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': 'PureBowlAI/1.0 (Food Safety Scanner)',
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      if (response.status === 404) {
        return {
          found: false,
          barcode,
          source: 'not_found',
          message:
            'This barcode was not found in the Open Food Facts database. Please upload a packaging photo or enter the product name, ingredients, and nutrition details manually.',
        };
      }
      throw new Error(`UPSTREAM_HTTP_${response.status}`);
    }

    const payload = (await response.json()) as {
      status?: number;
      product?: Record<string, unknown>;
    };

    if (payload.status !== 1 || !payload.product) {
      return {
        found: false,
        barcode,
        source: 'not_found',
        message:
          'No matching product record was found for this barcode in Open Food Facts. You can upload a clear photo of the packaging label or enter the ingredients manually.',
      };
    }

    const p = payload.product;
    const productName =
      cleanString(p.product_name_en) || cleanString(p.product_name) || cleanString(p.generic_name);
    const brand = cleanString(p.brands);
    const ingredientsText =
      cleanString(p.ingredients_text_en) || cleanString(p.ingredients_text);
    const servingSize = cleanString(p.serving_size);
    const quantity = cleanString(p.quantity);
    const allergensRaw = cleanString(p.allergens);
    const rawImage = cleanString(p.image_front_small_url) || cleanString(p.image_url);
    const safeImageUrl =
      rawImage.startsWith('https://') || rawImage.startsWith('http://') ? rawImage : undefined;

    const nutriments =
      p.nutriments && typeof p.nutriments === 'object'
        ? (p.nutriments as Record<string, unknown>)
        : undefined;

    const energyKcal = nutriments?.['energy-kcal_100g'];
    const sodiumG = nutriments?.['sodium_100g'];
    const saltG = nutriments?.['salt_100g'];

    let sodiumFormatted: string | undefined;
    if (typeof sodiumG === 'number' && Number.isFinite(sodiumG)) {
      sodiumFormatted = `${Math.round(sodiumG * 1000)} mg`;
    } else if (typeof saltG === 'number' && Number.isFinite(saltG)) {
      sodiumFormatted = `~${Math.round(saltG * 400)} mg (estimated from declared salt)`;
    }

    const nutritionFacts = {
      energy:
        typeof energyKcal === 'number' && Number.isFinite(energyKcal)
          ? `${energyKcal} kcal`
          : undefined,
      totalSugar: formatNutrient(nutriments, 'sugars', 'g'),
      addedSugar: formatNutrient(nutriments, 'added-sugars', 'g'),
      protein: formatNutrient(nutriments, 'proteins', 'g'),
      totalFat: formatNutrient(nutriments, 'fat', 'g'),
      saturatedFat: formatNutrient(nutriments, 'saturated-fat', 'g'),
      sodium: sodiumFormatted,
      fibre: formatNutrient(nutriments, 'fiber', 'g'),
    };

    const nutritionSummaryParts: string[] = [];
    if (nutritionFacts.energy) nutritionSummaryParts.push(`Energy: ${nutritionFacts.energy}/100g`);
    if (nutritionFacts.protein) nutritionSummaryParts.push(`Protein: ${nutritionFacts.protein}/100g`);
    if (nutritionFacts.totalSugar) nutritionSummaryParts.push(`Total Sugar: ${nutritionFacts.totalSugar}/100g`);
    if (nutritionFacts.addedSugar) nutritionSummaryParts.push(`Added Sugar: ${nutritionFacts.addedSugar}/100g`);
    if (nutritionFacts.totalFat) nutritionSummaryParts.push(`Total Fat: ${nutritionFacts.totalFat}/100g`);
    if (nutritionFacts.sodium) nutritionSummaryParts.push(`Sodium: ${nutritionFacts.sodium}/100g`);
    if (nutritionFacts.fibre) nutritionSummaryParts.push(`Fibre: ${nutritionFacts.fibre}/100g`);

    const warnings: string[] = [];
    if (!ingredientsText) {
      warnings.push('Ingredient list was missing in Open Food Facts. Please verify against the pack and enter it before analyzing.');
    }
    if (nutritionSummaryParts.length === 0) {
      warnings.push('Nutritional table values were not available in the database record.');
    }

    return {
      found: true,
      barcode,
      source: 'open_food_facts',
      message:
        'Product details retrieved from Open Food Facts. Always verify the text against your physical package before running the safety analysis.',
      product: {
        barcode,
        productName,
        brand,
        ingredientsText,
        nutritionText: nutritionSummaryParts.join(', '),
        servingSize: servingSize || 'Per 100 g',
        quantity,
        allergensRaw,
        imageUrl: safeImageUrl,
        source: 'barcode',
        nutritionFacts,
        extractionWarnings: warnings,
      },
    };
  } finally {
    clearTimeout(timeout);
  }
}
