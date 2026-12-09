/**
 * Pure recipe accounting helpers. Kept independent of Mineflayer so they can be
 * tested without importing the bot's full plugin stack.
 */

export function ingredientsFromPrismarineRecipe(recipe, getItemName) {
    if (typeof getItemName !== 'function') {
        throw new TypeError('getItemName must be a function');
    }

    const requiredIngredients = {};
    const addIngredients = ingredients => {
        for (const ingredient of ingredients) {
            if (!ingredient || !Number.isInteger(ingredient.id) || ingredient.id < 0) continue;

            const ingredientName = getItemName(ingredient.id);
            const count = Math.abs(Number(ingredient.count));
            if (typeof ingredientName !== 'string' || ingredientName.length === 0 ||
                !Number.isFinite(count) || count <= 0) continue;

            requiredIngredients[ingredientName] = (requiredIngredients[ingredientName] || 0) + count;
        }
    };

    if (Array.isArray(recipe?.inShape)) addIngredients(recipe.inShape.flat());
    if (Array.isArray(recipe?.ingredients)) addIngredients(recipe.ingredients);

    return requiredIngredients;
}

/**
 * Calculates how many times an action can be completed from available resources.
 * Requirements <= 0 and invalid values are ignored; missing inventory counts as zero.
 */
export function calculateLimitingResource(availableItems, requiredItems, discrete = true) {
    let limitingResource = null;
    let num = Infinity;

    for (const [itemType, rawRequired] of Object.entries(requiredItems || {})) {
        const required = Number(rawRequired);
        if (!Number.isFinite(required) || required <= 0) continue;

        const rawAvailable = Number(availableItems?.[itemType]);
        const available = Number.isFinite(rawAvailable) ? Math.max(0, rawAvailable) : 0;
        const possible = available / required;
        if (possible < num) {
            limitingResource = itemType;
            num = possible;
        }
    }

    if (num === Infinity) num = 0;
    if (discrete) num = Math.floor(num);
    return { num, limitingResource };
}
