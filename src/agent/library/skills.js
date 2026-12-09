import * as mc from "../../utils/mcdata.js";
import * as world from "./world.js";
import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import settings from "../../../settings.js";

const blockPlaceDelay = settings.block_place_delay == null ? 0 : settings.block_place_delay;
const useDelay = blockPlaceDelay > 0;

export function log(bot, message) {
    bot.output += message + '\n';
}

async function autoLight(bot) {
    if (world.shouldPlaceTorch(bot)) {
        try {
            const pos = world.getPosition(bot);
            return await placeBlock(bot, 'torch', pos.x, pos.y, pos.z, 'bottom', true);
        } catch (err) {return false;}
    }
    return false;
}

async function equipHighestAttack(bot) {
    let weapons = bot.inventory.items().filter(item => item.name.includes('sword') || (item.name.includes('axe') && !item.name.includes('pickaxe')) || item.name.includes('bow'));
    if (weapons.length === 0)
        weapons = bot.inventory.items().filter(item => item.name.includes('pickaxe') || item.name.includes('shovel'));
    if (weapons.length === 0)
        return;
    weapons.sort((a, b) => b.attackDamage - a.attackDamage);
    let weapon = weapons[0];
    if (weapon)
        await bot.equip(weapon, 'hand');
}

export async function craftRecipe(bot, itemName, num=1) {
    /**
     * Attempt to craft the given item name from a recipe. May craft many items.
     * @param {MinecraftBot} bot
     * @param {string} itemName
     * @param {number} num
     * @returns {Promise<boolean>}
     */
    let placedTable = false;
    const requestedCrafts = Math.floor(Number(num));
    try {
        if (!Number.isFinite(requestedCrafts) || requestedCrafts < 1) {
            log(bot, `Invalid number of crafts requested: ${num}.`);
            return false;
        }

        const craftingRecipes = mc.getItemCraftingRecipes(itemName);
        if (!Array.isArray(craftingRecipes) || craftingRecipes.length === 0) {
            log(bot, `${itemName} is either not an item, or it does not have a crafting recipe!`);
            return false;
        }

        // Prefer a recipe that does not require a crafting table.
        let recipes = bot.recipesFor(mc.getItemId(itemName), null, 1, null);
        let craftingTable = null;
        const craftingTableRange = 16;

        placeTable: if (!recipes || recipes.length === 0) {
            recipes = bot.recipesFor(mc.getItemId(itemName), null, 1, true);
            if (!recipes || recipes.length === 0) break placeTable;

            craftingTable = world.getNearestBlock(bot, 'crafting_table', craftingTableRange);
            if (!craftingTable) {
                if ((world.getInventoryCounts(bot).crafting_table || 0) < 1) {
                    log(bot, `Crafting ${itemName} requires a crafting table.`);
                    return false;
                }

                const pos = world.getNearestFreeSpace(bot, 1, 6);
                if (!pos) {
                    log(bot, `Could not find a safe space to place a crafting table for ${itemName}.`);
                    return false;
                }
                if (!await placeBlock(bot, 'crafting_table', pos.x, pos.y, pos.z)) {
                    log(bot, `Could not place a crafting table for ${itemName}.`);
                    return false;
                }
                placedTable = true;

                craftingTable = world.getNearestBlock(bot, 'crafting_table', craftingTableRange);
                if (!craftingTable) {
                    const atPosition = bot.blockAt(pos);
                    if (atPosition?.name === 'crafting_table') craftingTable = atPosition;
                }
                if (!craftingTable) {
                    log(bot, `The crafting table placement for ${itemName} could not be verified.`);
                    return false;
                }
                placedTable = true;
            }

            recipes = bot.recipesFor(mc.getItemId(itemName), null, 1, craftingTable);
        }

        if (!recipes || recipes.length === 0) {
            const requirement = Object.entries(craftingRecipes[0]?.[0] || {})
                .map(([key, value]) => `${key}: ${value}`).join(', ');
            log(bot, `You do not have the resources to craft a ${itemName}.${requirement ? ` It requires: ${requirement}.` : ''}`);
            return false;
        }

        if (craftingTable && bot.entity.position.distanceTo(craftingTable.position) > 4) {
            const reached = await goToNearestBlock(bot, 'crafting_table', 4, craftingTableRange);
            if (!reached) {
                log(bot, 'Could not reach the crafting table.');
                return false;
            }
        }

        const recipe = recipes[0];
        const inventory = world.getInventoryCounts(bot);
        const requiredIngredients = mc.ingredientsFromPrismarineRecipe(recipe);
        const craftLimit = mc.calculateLimitingResource(inventory, requiredIngredients);
        const craftsToMake = Math.min(craftLimit.num, requestedCrafts);

        if (!Number.isFinite(craftsToMake) || craftsToMake < 1) {
            log(bot, `You do not have the resources to craft a ${itemName}.`);
            return false;
        }

        const previousCount = inventory[itemName] || 0;
        await bot.craft(recipe, craftsToMake, craftingTable);

        // Mineflayer can resolve the craft promise before its inventory cache updates.
        const outputPerCraft = Number(recipe.result?.count);
        const expectedCount = previousCount + (Number.isFinite(outputPerCraft) && outputPerCraft > 0 ? outputPerCraft : 1) * craftsToMake;
        const inventoryDeadline = Date.now() + 2000;
        let newCount = world.getInventoryCounts(bot)[itemName] || 0;
        while (newCount < expectedCount && Date.now() < inventoryDeadline) {
            if (!await wait(bot, 50)) break;
            newCount = world.getInventoryCounts(bot)[itemName] || 0;
        }

        if (craftLimit.num < requestedCrafts) {
            log(bot, `Not enough ${craftLimit.limitingResource} to craft ${requestedCrafts}, crafted ${craftsToMake}. You now have ${newCount} ${itemName}.`);
        } else {
            log(bot, `Successfully crafted ${itemName}, you now have ${newCount} ${itemName}.`);
        }

        if (bot.armorManager?.equipAll) {
            try { await bot.armorManager.equipAll(); }
            catch (error) { log(bot, `Crafted ${itemName}, but could not auto-equip crafted armor: ${error.message}.`); }
        }
        return true;
    } finally {
        if (placedTable) {
            try {
                const recovered = await collectBlock(bot, 'crafting_table', 1);
                if (!recovered) log(bot, 'Could not recover the temporary crafting table.');
            } catch (error) {
                log(bot, `Could not recover the temporary crafting table: ${error.message}.`);
            }
        }
    }
}

export async function wait(bot, milliseconds) {
    /**
     * Waits for the given number of milliseconds.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} milliseconds, the number of milliseconds to wait.
     * @returns {Promise<boolean>} true if the wait was successful, false otherwise.
     * @example
     * await skills.wait(bot, 1000);
     **/
    // setTimeout is disabled to prevent unawaited code, so this is a safe alternative that enables interrupts
    let timeLeft = milliseconds;
    let startTime = Date.now();
    
    while (timeLeft > 0) {
        if (bot.interrupt_code) return false;
        
        let waitTime = Math.min(2000, timeLeft);
        await new Promise(resolve => setTimeout(resolve, waitTime));
        
        let elapsed = Date.now() - startTime;
        timeLeft = milliseconds - elapsed;
    }
    return true;
}

export async function smeltItem(bot, itemName, num=1) {
    /**
     * Smelt the requested quantity and always close the furnace window before cleanup.
     * @param {MinecraftBot} bot
     * @param {string} itemName
     * @param {number} num
     * @returns {Promise<boolean>}
     */
    if (!mc.isSmeltable(itemName)) {
        log(bot, `Cannot smelt ${itemName}. Hint: make sure you are smelting the 'raw' item.`);
        return false;
    }

    const requested = Math.floor(Number(num));
    if (!Number.isFinite(requested) || requested < 1) {
        log(bot, `Invalid smelting quantity: ${num}.`);
        return false;
    }

    let placedFurnace = false;
    let furnaceBlock = world.getNearestBlock(bot, 'furnace', 16);
    let furnace = null;
    let unstuckPaused = false;

    try {
        if (!furnaceBlock && (world.getInventoryCounts(bot).furnace || 0) > 0) {
            const pos = world.getNearestFreeSpace(bot, 1, 16);
            if (!pos) {
                log(bot, 'Could not find a safe space to place a furnace.');
                return false;
            }
            if (!await placeBlock(bot, 'furnace', pos.x, pos.y, pos.z)) {
                log(bot, 'Could not place a furnace.');
                return false;
            }
            placedFurnace = true;

            // Block updates can arrive after placeBlock resolves; poll the exact target
            // instead of mistaking a delayed world update for a failed placement.
            const placementDeadline = Date.now() + 2000;
            while (!furnaceBlock && Date.now() < placementDeadline) {
                const atPosition = bot.blockAt(pos);
                if (atPosition?.name === 'furnace') {
                    furnaceBlock = atPosition;
                    break;
                }
                furnaceBlock = world.getNearestBlock(bot, 'furnace', 16);
                if (!furnaceBlock) await new Promise(resolve => setTimeout(resolve, 100));
            }
            if (!furnaceBlock) {
                log(bot, 'Furnace placement could not be verified; attempting cleanup.');
                return false;
            }
        }

        if (!furnaceBlock) {
            log(bot, 'There is no furnace nearby and you do not have a furnace to place.');
            return false;
        }

        if (bot.entity.position.distanceTo(furnaceBlock.position) > 4) {
            const reached = await goToNearestBlock(bot, 'furnace', 4, 16);
            if (!reached) {
                log(bot, 'Could not reach the furnace.');
                return false;
            }
        }

        if (bot.modes?.pause) {
            bot.modes.pause('unstuck');
            unstuckPaused = true;
        }
        await bot.lookAt(furnaceBlock.position);
        furnace = await bot.openFurnace(furnaceBlock);

        const itemId = mc.getItemId(itemName);
        const inputItem = furnace.inputItem();
        if (inputItem && inputItem.type !== itemId && inputItem.count > 0) {
            log(bot, `The furnace is currently smelting ${mc.getItemName(inputItem.type)}.`);
            return false;
        }

        const inventory = world.getInventoryCounts(bot);
        if ((inventory[itemName] || 0) < requested) {
            log(bot, `You do not have enough ${itemName} to smelt ${requested}.`);
            return false;
        }

        const activeFuel = Number(furnace.fuel);
        if (!furnace.fuelItem() && !(Number.isFinite(activeFuel) && activeFuel > 0)) {
            const fuel = mc.getSmeltingFuel(bot);
            if (!fuel) {
                log(bot, `You have no fuel to smelt ${itemName}; you need coal, charcoal, or wood.`);
                return false;
            }

            const fuelOutput = Number(mc.getFuelSmeltOutput(fuel.name));
            if (!Number.isFinite(fuelOutput) || fuelOutput <= 0) {
                log(bot, `The fuel value for ${fuel.name} could not be determined.`);
                return false;
            }

            const fuelNeeded = Math.ceil(requested / fuelOutput);
            if (fuel.count < fuelNeeded) {
                log(bot, `You do not have enough ${fuel.name} to smelt ${requested} ${itemName}; you need ${fuelNeeded}.`);
                return false;
            }
            await furnace.putFuel(fuel.type, null, fuelNeeded);
            log(bot, `Added ${fuelNeeded} ${mc.getItemName(fuel.type)} to furnace fuel.`);
        }

        await furnace.putInput(itemId, null, requested);

        let total = 0;
        let smeltedItem = null;
        let lastProgress = Number(furnace.progress);
        let lastFuel = Number(furnace.fuel);
        let lastProgressAt = Date.now();

        while (total < requested && !bot.interrupt_code) {
            await new Promise(resolve => setTimeout(resolve, 500));
            if (bot.interrupt_code) break;

            const currentProgress = Number(furnace.progress);
            const currentFuel = Number(furnace.fuel);
            if ((Number.isFinite(currentProgress) && currentProgress !== lastProgress) ||
                (Number.isFinite(currentFuel) && currentFuel !== lastFuel)) {
                lastProgressAt = Date.now();
                if (Number.isFinite(currentProgress)) lastProgress = currentProgress;
                if (Number.isFinite(currentFuel)) lastFuel = currentFuel;
            }

            const output = furnace.outputItem();
            if (output) {
                const taken = await furnace.takeOutput();
                if (taken) {
                    smeltedItem = taken;
                    total += taken.count;
                    lastProgressAt = Date.now();
                }
            }

            if (Date.now() - lastProgressAt > 30000) break;
        }

        if (furnace.inputItem()) await furnace.takeInput();
        if (furnace.fuelItem()) await furnace.takeFuel();

        if (total === 0) {
            log(bot, `Failed to smelt ${itemName}.`);
            return false;
        }
        if (total < requested) {
            log(bot, `Only smelted ${total} ${smeltedItem?.name || itemName}.`);
            return false;
        }

        log(bot, `Successfully smelted ${itemName}, got ${total} ${smeltedItem?.name || itemName}.`);
        return true;
    } catch (error) {
        log(bot, `Smelting ${itemName} failed: ${error.message}.`);
        return false;
    } finally {
        if (furnace) {
            try { await bot.closeWindow(furnace); }
            catch (error) { log(bot, `Could not close the furnace window: ${error.message}.`); }
        }
        if (unstuckPaused && bot.modes?.unpause) {
            try { bot.modes.unpause('unstuck'); }
            catch (error) { log(bot, `Could not resume unstuck mode: ${error.message}.`); }
        }
        if (placedFurnace) {
            try {
                const recovered = await collectBlock(bot, 'furnace', 1);
                if (!recovered) log(bot, 'Could not recover the temporary furnace.');
            } catch (error) {
                log(bot, `Could not recover the temporary furnace: ${error.message}.`);
            }
        }
    }
}

export async function clearNearestFurnace(bot) {
    /**
     * Clears the nearest furnace of all items.
     * @param {MinecraftBot} bot
     * @returns {Promise<boolean>}
     */
    const furnaceBlock = world.getNearestBlock(bot, 'furnace', 32);
    if (!furnaceBlock) {
        log(bot, 'No furnace nearby to clear.');
        return false;
    }
    if (bot.entity.position.distanceTo(furnaceBlock.position) > 4) {
        const reached = await goToNearestBlock(bot, 'furnace', 4, 32);
        if (!reached) return false;
    }

    let furnace = null;
    try {
        furnace = await bot.openFurnace(furnaceBlock);
        const smeltedItem = furnace.outputItem() ? await furnace.takeOutput() : null;
        const inputItem = furnace.inputItem() ? await furnace.takeInput() : null;
        const fuelItem = furnace.fuelItem() ? await furnace.takeFuel() : null;
        const smeltedName = smeltedItem ? `${smeltedItem.count} ${smeltedItem.name}` : '0 smelted items';
        const inputName = inputItem ? `${inputItem.count} ${inputItem.name}` : '0 input items';
        const fuelName = fuelItem ? `${fuelItem.count} ${fuelItem.name}` : '0 fuel items';
        log(bot, `Cleared furnace, received ${smeltedName}, ${inputName}, and ${fuelName}.`);
        return true;
    } catch (error) {
        log(bot, `Could not clear furnace: ${error.message}.`);
        return false;
    } finally {
        if (furnace) {
            try { await bot.closeWindow(furnace); }
            catch (error) { log(bot, `Could not close the furnace window: ${error.message}.`); }
        }
    }
}

export async function attackNearest(bot, mobType, kill=true) {
    /**
     * Attack mob of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} mobType, the type of mob to attack.
     * @param {boolean} kill, whether or not to continue attacking until the mob is dead. Defaults to true.
     * @returns {Promise<boolean>} true if the mob was attacked, false if the mob type was not found.
     * @example
     * await skills.attackNearest(bot, "zombie", true);
     **/
    bot.modes.pause('cowardice');
    if (mobType === 'drowned' || mobType === 'cod' || mobType === 'salmon' || mobType === 'tropical_fish' || mobType === 'squid')
        bot.modes.pause('self_preservation'); // so it can go underwater. TODO: have an drowning mode so we don't turn off all self_preservation
    const mob = world.getNearbyEntities(bot, 24).find(entity => entity.name === mobType);
    if (mob) {
        return await attackEntity(bot, mob, kill);
    }
    log(bot, 'Could not find any '+mobType+' to attack.');
    return false;
}

export async function attackEntity(bot, entity, kill=true) {
    /**
     * Attack a nearby entity.
     * @param {MinecraftBot} bot
     * @param {Entity} entity
     * @returns {Promise<boolean>}
     */
    if (!entity?.position || entity.isValid === false) return false;
    const targetId = String(entity.id);
    await equipHighestAttack(bot);

    const shield = bot.inventory.items().find(item => item.name.includes('shield'));
    if (shield && entity.name !== 'creeper') await bot.equip(shield, 'off-hand');

    if (!kill) {
        if (bot.entity.position.distanceTo(entity.position) > 5) {
            const reached = await goToPosition(bot, entity.position.x, entity.position.y, entity.position.z, 3);
            if (!reached) return false;
        }
        if (entity.isValid === false || !bot.entities?.[targetId]) return false;
        await bot.attack(entity);
        return true;
    }

    if (!bot.pvp?.attack) {
        log(bot, 'Combat plugin is unavailable.');
        return false;
    }

    const deadline = Date.now() + 120000;
    try {
        bot.pvp.attack(entity);
        while (bot.entities?.[targetId] === entity && entity.isValid !== false &&
            !bot.interrupt_code && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 500));
        }
        if (bot.interrupt_code) return false;
        if (Date.now() >= deadline && bot.entities?.[targetId] === entity) {
            log(bot, `Stopped attacking ${entity.name}: combat did not finish before the timeout.`);
            return false;
        }

        log(bot, `${entity.name} is no longer present nearby.`);
        await pickupNearbyItems(bot);
        return true;
    } finally {
        bot.pvp.stop();
    }
}

export async function defendSelf(bot, range=9) {
    /**
     * Defend yourself from nearby hostile mobs until no target remains.
     * @param {MinecraftBot} bot
     * @param {number} range
     * @returns {Promise<boolean>}
     */
    const temporarilyPaused = [];
    for (const mode of ['self_defense', 'cowardice']) {
        if (!bot.modes.isPaused?.(mode)) {
            bot.modes.pause(mode);
            temporarilyPaused.push(mode);
        }
    }

    let attacked = false;
    try {
        let enemy = world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), range);
        while (enemy && !bot.interrupt_code) {
            const isCreeper = enemy.name === 'creeper';
            const hasBow = bot.inventory.items().some(item => item.name.includes('bow'));
            const hasArrows = bot.inventory.items().some(item => item.name.includes('arrow'));

            if (isCreeper && hasBow && hasArrows) {
                await equipHighestAttack(bot);
                const distance = bot.entity.position.distanceTo(enemy.position);
                if (distance < 16) {
                    const reached = await goToGoal(bot,
                        new pf.goals.GoalInvert(new pf.goals.GoalFollow(enemy, 16)));
                    if (!reached && bot.entity.position.distanceTo(enemy.position) < 8) {
                        log(bot, 'Could not maintain safe distance from the creeper.');
                        return false;
                    }
                }
                bot.pvp.attack(enemy);
                attacked = true;
                await new Promise(resolve => setTimeout(resolve, 1000));
            } else {
                await equipHighestAttack(bot);
                const shield = bot.inventory.items().find(item => item.name.includes('shield'));
                if (shield) await bot.equip(shield, 'off-hand');

                if (bot.entity.position.distanceTo(enemy.position) >= 4 &&
                    enemy.name !== 'creeper' && enemy.name !== 'phantom') {
                    await goToGoal(bot, new pf.goals.GoalFollow(enemy, 3.5));
                }
                if (bot.entity.position.distanceTo(enemy.position) <= 2) {
                    await goToGoal(bot,
                        new pf.goals.GoalInvert(new pf.goals.GoalFollow(enemy, 2)));
                }
                bot.pvp.attack(enemy);
                attacked = true;
                await new Promise(resolve => setTimeout(resolve, 500));
            }

            enemy = world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), range);
        }

        if (bot.interrupt_code) return false;
        if (attacked) log(bot, 'Successfully defended yourself.');
        else log(bot, 'No enemies nearby to defend yourself from.');
        return attacked;
    } finally {
        bot.pvp.stop();
        bot.clearControlStates?.();
        for (const mode of temporarilyPaused) bot.modes.unpause(mode);
    }
}

export async function collectBlock(bot, blockType, num=1, exclude=null) {
    /**
     * Collect one of the given block type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} blockType, the type of block to collect.
     * @param {number} num, the number of blocks to collect. Defaults to 1.
     * @param {list} exclude, a list of positions to exclude from the search. Defaults to null.
     * @returns {Promise<boolean>} true if the block was collected, false if the block type was not found.
     * @example
     * await skills.collectBlock(bot, "oak_log");
     **/
    const requested = Math.floor(Number(num));
    if (typeof blockType !== 'string' || blockType.length === 0 ||
        !Number.isFinite(requested) || requested < 1) {
        log(bot, `Invalid block type or number of blocks to collect: ${blockType}, ${num}.`);
        return false;
    }
    let blocktypes = [blockType];
    if (blockType === 'coal' || blockType === 'diamond' || blockType === 'emerald' || blockType === 'iron' || blockType === 'gold' || blockType === 'lapis_lazuli' || blockType === 'redstone')
        blocktypes.push(blockType+'_ore');
    if (blockType.endsWith('ore'))
        blocktypes.push('deepslate_'+blockType);
    if (blockType === 'dirt')
        blocktypes.push('grass_block');
    if (blockType === 'cobblestone')
        blocktypes.push('stone');
    const isLiquid = blockType === 'lava' || blockType === 'water';

    let collected = 0;
    const excludedBlocks = Array.isArray(exclude) ? exclude : [];
    const BLOCK_TIMEOUT_MS = 15000; // 15 second per-block timeout

    const movements = new pf.Movements(bot);
    movements.dontMineUnderFallingBlock = false;
    movements.dontCreateFlow = true;

    // Blocks to ignore safety for, usually next to lava/water
    const unsafeBlocks = ['obsidian'];

    for (let i=0; i<requested; i++) {
        let blocks = world.getNearestBlocksWhere(bot, block => {
            if (!block) {
                return false;
            }
            if (!blocktypes.includes(block.name)) {
                return false;
            }
            // Skip blocks we've already failed on
            for (let position of excludedBlocks) {
                if (!block?.position || !position ||
                    position.x == null || position.y == null || position.z == null) {
                    continue;
                }
                if (block.position.x === position.x && block.position.y === position.y && block.position.z === position.z) {
                    return false;
                }
            }
            if (isLiquid) {
                // collect only source blocks
                return block.metadata === 0;
            }
            
            return movements.safeToBreak(block) || unsafeBlocks.includes(block.name);
        }, 64, 1);

        if (blocks.length === 0) {
            if (collected === 0)
                log(bot, `No ${blockType} nearby to collect.`);
            else
                log(bot, `No more ${blockType} nearby to collect.`);
            break;
        }
        const block = blocks[0];
        await bot.tool.equipForBlock(block);
        if (isLiquid) {
            const bucket = bot.inventory.findInventoryItem('bucket');
            if (!bucket) {
                log(bot, `Don't have bucket to harvest ${blockType}.`);
                return false;
            }
            await bot.equip(bucket, 'hand');
        }
        const itemId = bot.heldItem ? bot.heldItem.type : null
        if (!block.canHarvest(itemId)) {
            log(bot, `Don't have right tools to harvest ${blockType}.`);
            return false;
        }
        try {
            let success = false;
            if (isLiquid) {
                const filledBucketName = `${blockType}_bucket`;
                const previousFilledBucketCount = world.getInventoryCounts(bot)[filledBucketName] || 0;
                const used = await useToolOnBlock(bot, 'bucket', block);
                if (used) {
                    const deadline = Date.now() + 1500;
                    while (Date.now() < deadline) {
                        const currentSource = bot.blockAt(block.position);
                        const filledBucketCount = world.getInventoryCounts(bot)[filledBucketName] || 0;
                        if (filledBucketCount > previousFilledBucketCount ||
                            (currentSource && currentSource.name !== blockType)) {
                            success = true;
                            break;
                        }
                        await new Promise(resolve => setTimeout(resolve, 100));
                    }
                }
                if (!success) {
                    log(bot, `The ${blockType} source was not collected successfully.`);
                    excludedBlocks.push({ x: block.position.x, y: block.position.y, z: block.position.z });
                }
            }
            else if (mc.mustCollectManually(blockType)) {
                const reached = await goToPosition(bot, block.position.x, block.position.y, block.position.z, 2);
                if (!reached) {
                    log(bot, `Could not reach ${blockType} at ${block.position} to collect it.`);
                    excludedBlocks.push({ x: block.position.x, y: block.position.y, z: block.position.z });
                    continue;
                }
                const currentBlock = bot.blockAt(block.position);
                if (!currentBlock || currentBlock.type !== block.type) continue;
                await bot.dig(currentBlock);
                await pickupNearbyItems(bot);
                success = true;
            }
            else {
                // Bound each collection attempt, but cancel and settle the plugin task before
                // moving to another target. Promise.race alone leaves Mineflayer's task running.
                const collectPromise = bot.collectBlock.collect(block);
                let timeoutId;
                const timeoutPromise = new Promise((_, reject) => {
                    timeoutId = setTimeout(() => reject(new Error('collect timeout')), BLOCK_TIMEOUT_MS);
                });
                try {
                    await Promise.race([collectPromise, timeoutPromise]);
                    success = true;
                } catch (collectError) {
                    if (collectError?.message !== 'collect timeout') throw collectError;

                    log(bot, `Timeout collecting ${blockType} at ${block.position.x},${block.position.y},${block.position.z}; cancelling the active collection task.`);
                    try {
                        if (typeof bot.collectBlock?.cancelTask === 'function') {
                            await bot.collectBlock.cancelTask();
                        } else {
                            bot.pathfinder?.stop();
                        }
                    } catch (cancelError) {
                        log(bot, `Could not cancel the timed-out collection task: ${cancelError.message}.`);
                        bot.pathfinder?.stop();
                    }
                    await collectPromise.catch(() => {});
                    excludedBlocks.push({ x: block.position.x, y: block.position.y, z: block.position.z });
                    continue;
                } finally {
                    clearTimeout(timeoutId);
                }
            }
            if (success)
                collected++;
            await autoLight(bot);
        }
        catch (err) {
            if (err.name === 'NoChests') {
                log(bot, `Failed to collect ${blockType}: Inventory full, no place to deposit.`);
                break;
            }
            else {
                log(bot, `Failed to collect ${blockType}: ${err}.`);
                // Add the current block to excluded list if we have it
                if (block) {
                    excludedBlocks.push({ x: block.position.x, y: block.position.y, z: block.position.z });
                }
                continue;
            }
        }
        
        if (bot.interrupt_code)
            break;  
    }
    log(bot, `Collected ${collected} ${blockType}.`);
    return collected > 0;
}

export async function pickupNearbyItems(bot) {
    /**
     * Pick up nearby item entities without digging through the world.
     * @param {MinecraftBot} bot
     * @returns {Promise<boolean>} true if at least one item entity was collected.
     */
    const distance = 8;
    const getNearestItem = () => bot.nearestEntity(entity =>
        entity.name === 'item' && bot.entity.position.distanceTo(entity.position) < distance
    );
    let nearestItem = getNearestItem();
    let pickedUp = 0;

    while (nearestItem && !bot.interrupt_code) {
        const movements = new pf.Movements(bot);
        movements.canDig = false;
        bot.pathfinder.setMovements(movements);

        const reached = await goToGoal(bot, new pf.goals.GoalFollow(nearestItem, 1));
        if (!reached) break;

        const deadline = Date.now() + 1500;
        while (Date.now() < deadline && !bot.interrupt_code &&
            nearestItem.isValid !== false &&
            bot.entity.position.distanceTo(nearestItem.position) > 1.2) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }

        const stillPresent = Object.values(bot.entities || {}).includes(nearestItem) &&
            nearestItem.isValid !== false;
        if (!stillPresent) {
            pickedUp++;
            nearestItem = getNearestItem();
            continue;
        }

        // A still-visible entity after approaching it may be inaccessible (water, height,
        // obstruction). Avoid spinning on the same item forever.
        break;
    }

    log(bot, `Picked up ${pickedUp} items.`);
    return pickedUp > 0;
}

export async function breakBlockAt(bot, x, y, z) {
    /**
     * Break the block at the given position. Will use the bot's equipped item.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate of the block to break.
     * @param {number} y, the y coordinate of the block to break.
     * @param {number} z, the z coordinate of the block to break.
     * @returns {Promise<boolean>} true if the block was broken, false otherwise.
     * @example
     * let position = world.getPosition(bot);
     * await skills.breakBlockAt(bot, position.x, position.y - 1, position.x);
     **/
    if (x == null || y == null || z == null) throw new Error('Invalid position to break block at.');
    let block = bot.blockAt(new Vec3(x, y, z));
    if (!block) {
        log(bot, `Cannot break block at ${x}, ${y}, ${z}: world data is not loaded.`);
        return false;
    }
    if (block.name !== 'air' && block.name !== 'water' && block.name !== 'lava') {
        if (bot.modes.isOn('cheat')) {
            if (useDelay) { await new Promise(resolve => setTimeout(resolve, blockPlaceDelay)); }
            let msg = '/setblock ' + Math.floor(x) + ' ' + Math.floor(y) + ' ' + Math.floor(z) + ' air';
            bot.chat(msg);
            log(bot, `Used /setblock to break block at ${x}, ${y}, ${z}.`);
            return true;
        }

        if (bot.entity.position.distanceTo(block.position) > 4.5) {
            let pos = block.position;
            let movements = new pf.Movements(bot);
            movements.canPlaceOn = false;
            movements.allow1by1towers = false;
            bot.pathfinder.setMovements(movements);
            const reached = await goToGoal(bot, new pf.goals.GoalNear(pos.x, pos.y, pos.z, 4));
            if (!reached || bot.entity.position.distanceTo(block.position) > 4.5) {
                log(bot, `Cannot reach ${block.name} to break it.`);
                return false;
            }
        }
        if (bot.game.gameMode !== 'creative') {
            await bot.tool.equipForBlock(block);
            const itemId = bot.heldItem ? bot.heldItem.type : null
            if (!block.canHarvest(itemId)) {
                log(bot, `Don't have right tools to break ${block.name}.`);
                return false;
            }
        }
        await bot.dig(block, true);
        log(bot, `Broke ${block.name} at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}.`);
    }
    else {
        log(bot, `Skipping block at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)} because it is ${block.name}.`);
        return false;
    }
    return true;
}


export async function placeBlock(bot, blockType, x, y, z, placeOn='bottom', dontCheat=false) {
    /**
     * Place the given block type at the given position. It will build off from any adjacent blocks. Will fail if there is a block in the way or nothing to build off of.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} blockType, the type of block to place, which can be a block or item name.
     * @param {number} x, the x coordinate of the block to place.
     * @param {number} y, the y coordinate of the block to place.
     * @param {number} z, the z coordinate of the block to place.
     * @param {string} placeOn, the preferred side of the block to place on. Can be 'top', 'bottom', 'north', 'south', 'east', 'west', or 'side'. Defaults to bottom. Will place on first available side if not possible.
     * @param {boolean} dontCheat, overrides cheat mode to place the block normally. Defaults to false.
     * @returns {Promise<boolean>} true if the block was placed, false otherwise.
     * @example
     * let p = world.getPosition(bot);
     * await skills.placeBlock(bot, "oak_log", p.x + 2, p.y, p.x);
     * await skills.placeBlock(bot, "torch", p.x + 1, p.y, p.x, 'side');
     **/
    const target_dest = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));

    if (blockType === 'air') {
        log(bot, `Placing air (removing block) at ${target_dest}.`);
        return await breakBlockAt(bot, x, y, z);
    }

    if (bot.modes.isOn('cheat') && !dontCheat) {
        if (bot.restrict_to_inventory) {
            let block = bot.inventory.findInventoryItem(blockType);
            if (!block) {
                log(bot, `Cannot place ${blockType}, you are restricted to your current inventory.`);
                return false;
            }
        }

        // invert the facing direction
        let face = placeOn === 'north' ? 'south' : placeOn === 'south' ? 'north' : placeOn === 'east' ? 'west' : 'east';
        if (blockType.includes('torch') && placeOn !== 'bottom') {
            // insert wall_ before torch
            blockType = blockType.replace('torch', 'wall_torch');
            if (placeOn !== 'side' && placeOn !== 'top') {
                blockType += `[facing=${face}]`;
            }
        }
        if (blockType.includes('button') || blockType === 'lever') {
            if (placeOn === 'top') {
                blockType += `[face=ceiling]`;
            }
            else if (placeOn === 'bottom') {
                blockType += `[face=floor]`;
            }
            else {
                blockType += `[facing=${face}]`;
            }
        }
        if (blockType === 'ladder' || blockType === 'repeater' || blockType === 'comparator') {
            blockType += `[facing=${face}]`;
        }
        if (blockType.includes('stairs')) {
            blockType += `[facing=${face}]`;
        }
        if (useDelay) { await new Promise(resolve => setTimeout(resolve, blockPlaceDelay)); }
        let msg = '/setblock ' + Math.floor(x) + ' ' + Math.floor(y) + ' ' + Math.floor(z) + ' ' + blockType;
        bot.chat(msg);
        if (blockType.includes('door')) {
            if (useDelay) await new Promise(resolve => setTimeout(resolve, blockPlaceDelay));
            bot.chat('/setblock ' + Math.floor(x) + ' ' + Math.floor(y+1) + ' ' + Math.floor(z) + ' ' + blockType + '[half=upper]');
        }
        if (blockType.includes('bed')) {
            if (useDelay) await new Promise(resolve => setTimeout(resolve, blockPlaceDelay));
            bot.chat('/setblock ' + Math.floor(x) + ' ' + Math.floor(y) + ' ' + Math.floor(z-1) + ' ' + blockType + '[part=head]');
        }
        log(bot, `Used /setblock to place ${blockType} at ${target_dest}.`);
        return true;
    }

    let item_name = blockType;
    if (item_name == "redstone_wire")
        item_name = "redstone";
    else if (item_name === 'water') {
        item_name = 'water_bucket';
    }
    else if (item_name === 'lava') {
        item_name = 'lava_bucket';
    }
    let block_item = bot.inventory.findInventoryItem(item_name);
    if (!block_item && bot.game.gameMode === 'creative' && !bot.restrict_to_inventory) {
        await bot.creative.setInventorySlot(36, mc.makeItem(item_name, 1)); // 36 is first hotbar slot
        block_item = bot.inventory.findInventoryItem(item_name);
    }
    if (!block_item) {
        log(bot, `Don't have any ${item_name} to place.`);
        return false;
    }

    const targetBlock = bot.blockAt(target_dest);
    if (!targetBlock) {
        log(bot, `Cannot place ${blockType} at ${target_dest}: target world data is not loaded.`);
        return false;
    }
    if (targetBlock.name === blockType || (targetBlock.name === 'grass_block' && blockType === 'dirt')) {
        log(bot, `${blockType} already at ${targetBlock.position}.`);
        return false;
    }
    const empty_blocks = ['air', 'water', 'lava', 'grass', 'short_grass', 'tall_grass', 'snow', 'dead_bush', 'fern'];
    if (!empty_blocks.includes(targetBlock.name)) {
        log(bot, `${targetBlock.name} in the way at ${targetBlock.position}.`);
        const removed = await breakBlockAt(bot, x, y, z);
        if (!removed) {
            log(bot, `Cannot place ${blockType} at ${targetBlock.position}: block in the way.`);
            return false;
        }
        await new Promise(resolve => setTimeout(resolve, 200)); // wait for block to break
        const refreshedTarget = bot.blockAt(target_dest);
        if (!refreshedTarget || !['air', 'water', 'lava', 'grass', 'short_grass', 'tall_grass', 'snow', 'dead_bush', 'fern'].includes(refreshedTarget.name)) {
            log(bot, `Could not clear the target position for ${blockType}.`);
            return false;
        }
    }
    // get the buildoffblock and facevec based on whichever adjacent block is not empty
    let buildOffBlock = null;
    let faceVec = null;
    const dir_map = {
        'top': Vec3(0, 1, 0),
        'bottom': Vec3(0, -1, 0),
        'north': Vec3(0, 0, -1),
        'south': Vec3(0, 0, 1),
        'east': Vec3(1, 0, 0),
        'west': Vec3(-1, 0, 0),
    }
    let dirs = [];
    if (placeOn === 'side') {
        dirs.push(dir_map['north'], dir_map['south'], dir_map['east'], dir_map['west']);
    }
    else if (dir_map[placeOn] !== undefined) {
        dirs.push(dir_map[placeOn]);
    }
    else {
        dirs.push(dir_map['bottom']);
        log(bot, `Unknown placeOn value "${placeOn}". Defaulting to bottom.`);
    }
    dirs.push(...Object.values(dir_map).filter(d => !dirs.includes(d)));

    for (let d of dirs) {
        const block = bot.blockAt(target_dest.plus(d));
        if (block && !empty_blocks.includes(block.name)) {
            buildOffBlock = block;
            faceVec = new Vec3(-d.x, -d.y, -d.z); // invert
            break;
        }
    }
    if (!buildOffBlock) {
        log(bot, `Cannot place ${blockType} at ${targetBlock.position}: nothing to place on.`);
        return false;
    }

    const pos = bot.entity.position;
    const pos_above = pos.plus(Vec3(0,1,0));
    const dont_move_for = ['torch', 'redstone_torch', 'redstone', 'lever', 'button', 'rail', 'detector_rail', 
        'powered_rail', 'activator_rail', 'tripwire_hook', 'tripwire', 'water_bucket', 'string'];
    if (!dont_move_for.includes(item_name) && (pos.distanceTo(targetBlock.position) < 1.1 || pos_above.distanceTo(targetBlock.position) < 1.1)) {
        // too close
        let goal = new pf.goals.GoalNear(targetBlock.position.x, targetBlock.position.y, targetBlock.position.z, 2);
        let inverted_goal = new pf.goals.GoalInvert(goal);
        try {
            const repositioned = await goToGoal(bot, inverted_goal);
            if (!repositioned) {
                log(bot, `Could not move into a safe position to place ${blockType}.`);
                return false;
            }
        } catch (error) {
            log(bot, `Could not move into a safe position to place ${blockType}: ${error.message}.`);
            return false;
        }
    }
    if (bot.entity.position.distanceTo(targetBlock.position) > 4.5) {
        // too far
        let pos = targetBlock.position;
        let movements = new pf.Movements(bot);
        bot.pathfinder.setMovements(movements);
        const reached = await goToGoal(bot, new pf.goals.GoalNear(pos.x, pos.y, pos.z, 4));
        if (!reached || bot.entity.position.distanceTo(targetBlock.position) > 5) {
            log(bot, `Could not reach the target to place ${blockType}.`);
            return false;
        }
    }

    // will throw error if an entity is in the way, and sometimes even if the block was placed
    try {
        if (item_name.includes('bucket')) {
            const used = await useToolOnBlock(bot, item_name, buildOffBlock);
            if (!used) return false;
            const placementDeadline = Date.now() + 1500;
            while (Date.now() < placementDeadline) {
                const observed = bot.blockAt(target_dest);
                if (observed && observed.name === blockType) {
                    log(bot, `Placed ${blockType} at ${target_dest}.`);
                    return true;
                }
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            log(bot, `Placement of ${blockType} at ${target_dest} was not confirmed by the server.`);
            return false;
        }
        else {
            await bot.equip(block_item, 'hand');
            await bot.lookAt(buildOffBlock.position.offset(0.5, 0.5, 0.5));
            await bot.placeBlock(buildOffBlock, faceVec);
            const placementDeadline = Date.now() + 1500;
            let placed = false;
            while (Date.now() < placementDeadline) {
                const observed = bot.blockAt(target_dest);
                if (observed && observed.name === blockType) {
                    placed = true;
                    break;
                }
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            if (!placed) {
                log(bot, `Placement of ${blockType} at ${target_dest} was not confirmed by the server.`);
                return false;
            }
            log(bot, `Placed ${blockType} at ${target_dest}.`);
            return true;
        }
    } catch (err) {
        log(bot, `Failed to place ${blockType} at ${target_dest}.`);
        return false;
    }
}

export async function equip(bot, itemName) {
    /**
     * Equip the given item to the proper body part, like tools or armor.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item or block name to equip.
     * @returns {Promise<boolean>} true if the item was equipped, false otherwise.
     * @example
     * await skills.equip(bot, "iron_pickaxe");
     **/
    if (itemName === 'hand') {
        await bot.unequip('hand');
        log(bot, `Unequipped hand.`);
        return true;
    }
    let item = bot.inventory.slots.find(slot => slot && slot.name === itemName);
    if (!item) {
        if (bot.game.gameMode === "creative") {
            await bot.creative.setInventorySlot(36, mc.makeItem(itemName, 1));
            item = bot.inventory.findInventoryItem(itemName);
        }
        else {
            log(bot, `You do not have any ${itemName} to equip.`);
            return false;
        }
    }
    if (itemName.includes('leggings')) {
        await bot.equip(item, 'legs');
    }
    else if (itemName.includes('boots')) {
        await bot.equip(item, 'feet');
    }
    else if (itemName.includes('helmet')) {
        await bot.equip(item, 'head');
    }
    else if (itemName.includes('chestplate') || itemName.includes('elytra')) {
        await bot.equip(item, 'torso');
    }
    else if (itemName.includes('shield')) {
        await bot.equip(item, 'off-hand');
    }
    else {
        await bot.equip(item, 'hand');
    }
    log(bot, `Equipped ${itemName}.`);
    return true;
}

export async function discard(bot, itemName, num=-1) {
    /**
     * Discard the given item.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item or block name to discard.
     * @param {number} num, the number of items to discard. Defaults to -1, which discards all items.
     * @returns {Promise<boolean>} true if the item was discarded, false otherwise.
     * @example
     * await skills.discard(bot, "oak_log");
     **/
    let discarded = 0;
    while (true) {
        let item = bot.inventory.findInventoryItem(itemName);
        if (!item) {
            break;
        }
        let to_discard = num === -1 ? item.count : Math.min(num - discarded, item.count);
        await bot.toss(item.type, null, to_discard);
        discarded += to_discard;
        if (num !== -1 && discarded >= num) {
            break;
        }
    }
    if (discarded === 0) {
        log(bot, `You do not have any ${itemName} to discard.`);
        return false;
    }
    log(bot, `Discarded ${discarded} ${itemName}.`);
    return true;
}

export async function putInChest(bot, itemName, num=-1) {
    /**
     * Put the requested quantity of an item into the nearest chest.
     * @param {MinecraftBot} bot
     * @param {string} itemName
     * @param {number} num
     * @returns {Promise<boolean>}
     */
    if (num !== -1 && (!Number.isFinite(num) || num < 1)) {
        log(bot, `Invalid chest deposit quantity: ${num}.`);
        return false;
    }
    const chest = world.getNearestBlock(bot, 'chest', 32);
    if (!chest) {
        log(bot, 'Could not find a chest nearby.');
        return false;
    }

    const item = bot.inventory.findInventoryItem(itemName);
    if (!item) {
        log(bot, `You do not have any ${itemName} to put in the chest.`);
        return false;
    }

    const reached = await goToPosition(bot, chest.position.x, chest.position.y, chest.position.z, 2);
    if (!reached || bot.entity.position.distanceTo(chest.position) > 5) {
        log(bot, 'Could not reach the chest.');
        return false;
    }

    const toPut = num === -1 ? item.count : Math.min(Math.floor(num), item.count);
    if (toPut < 1) return false;

    let container = null;
    try {
        container = await bot.openContainer(chest);
        await container.deposit(item.type, null, toPut);
        log(bot, `Successfully put ${toPut} ${itemName} in the chest.`);
        return true;
    } catch (error) {
        log(bot, `Could not deposit ${itemName} in the chest: ${error.message}.`);
        return false;
    } finally {
        if (container) {
            try { await container.close(); }
            catch (error) { log(bot, `Could not close the chest window: ${error.message}.`); }
        }
    }
}

export async function takeFromChest(bot, itemName, num=-1) {
    /**
     * Take the requested quantity of an item from the nearest chest.
     * @param {MinecraftBot} bot
     * @param {string} itemName
     * @param {number} num
     * @returns {Promise<boolean>}
     */
    if (num !== -1 && (!Number.isFinite(num) || num < 1)) {
        log(bot, `Invalid chest withdrawal quantity: ${num}.`);
        return false;
    }

    const chest = world.getNearestBlock(bot, 'chest', 32);
    if (!chest) {
        log(bot, 'Could not find a chest nearby.');
        return false;
    }
    const reached = await goToPosition(bot, chest.position.x, chest.position.y, chest.position.z, 2);
    if (!reached || bot.entity.position.distanceTo(chest.position) > 5) {
        log(bot, 'Could not reach the chest.');
        return false;
    }

    let container = null;
    try {
        container = await bot.openContainer(chest);
        const matchingItems = container.containerItems().filter(item => item.name === itemName);
        const totalAvailable = matchingItems.reduce((sum, item) => sum + item.count, 0);
        const requested = num === -1 ? totalAvailable : Math.min(num, totalAvailable);
        if (requested <= 0) {
            log(bot, `Could not find any ${itemName} in the chest.`);
            return false;
        }

        let remaining = requested;
        let totalTaken = 0;
        for (const item of matchingItems) {
            if (remaining <= 0) break;
            const toTake = Math.min(remaining, item.count);
            await container.withdraw(item.type, null, toTake);
            totalTaken += toTake;
            remaining -= toTake;
        }

        log(bot, `Successfully took ${totalTaken} ${itemName} from the chest.`);
        return totalTaken > 0;
    } catch (error) {
        log(bot, `Could not take ${itemName} from the chest: ${error.message}.`);
        return false;
    } finally {
        if (container) {
            try { await container.close(); }
            catch (error) { log(bot, `Could not close the chest window: ${error.message}.`); }
        }
    }
}
export async function viewChest(bot) {
    /**
     * View the contents of the nearest chest.
     * @param {MinecraftBot} bot
     * @returns {Promise<boolean>}
     */
    const chest = world.getNearestBlock(bot, 'chest', 32);
    if (!chest) {
        log(bot, 'Could not find a chest nearby.');
        return false;
    }
    const reached = await goToPosition(bot, chest.position.x, chest.position.y, chest.position.z, 2);
    if (!reached || bot.entity.position.distanceTo(chest.position) > 5) {
        log(bot, 'Could not reach the chest.');
        return false;
    }

    let container = null;
    try {
        container = await bot.openContainer(chest);
        const items = container.containerItems();
        if (items.length === 0) {
            log(bot, 'The chest is empty.');
        } else {
            log(bot, 'The chest contains:');
            for (const item of items) log(bot, `${item.count} ${item.name}`);
        }
        return true;
    } catch (error) {
        log(bot, `Could not view chest: ${error.message}.`);
        return false;
    } finally {
        if (container) {
            try { await container.close(); }
            catch (error) { log(bot, `Could not close the chest window: ${error.message}.`); }
        }
    }
}

export async function consume(bot, itemName="") {
    /**
     * Eat/drink the given item.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item to eat/drink.
     * @returns {Promise<boolean>} true if the item was eaten, false otherwise.
     * @example
     * await skills.eat(bot, "apple");
     **/
    let item, name;
    if (itemName) {
        item = bot.inventory.findInventoryItem(itemName);
        name = itemName;
    }
    if (!item) {
        log(bot, `You do not have any ${name} to eat.`);
        return false;
    }
    await bot.equip(item, 'hand');
    await bot.consume();
    log(bot, `Consumed ${item.name}.`);
    return true;
}


export async function giveToPlayer(bot, itemType, username, num=1) {
    /**
     * Give items to another player and confirm that they collect the dropped item.
     * @param {MinecraftBot} bot
     * @param {string} itemType
     * @param {string} username
     * @param {number} num
     * @returns {Promise<boolean>}
     */
    if (bot.username === username) {
        log(bot, 'You cannot give items to yourself.');
        return false;
    }
    const playerEntry = bot.players?.[username];
    let player = playerEntry?.entity;
    if (!player) {
        log(bot, `Could not find ${username}.`);
        return false;
    }

    if (!await goToPlayer(bot, username, 3)) return false;
    player = bot.players?.[username]?.entity || player;

    if (bot.entity.position.y < player.position.y - 1) {
        if (!await goToPlayer(bot, username, 1)) return false;
        player = bot.players?.[username]?.entity || player;
    }

    if (bot.entity.position.distanceTo(player.position) < 2) {
        await moveAwayFromEntity(bot, player, 2);
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && !bot.interrupt_code &&
            bot.entity.position.distanceTo(player.position) < 2) {
            await new Promise(resolve => setTimeout(resolve, 150));
        }
        if (bot.entity.position.distanceTo(player.position) < 2) {
            log(bot, `Failed to give ${itemType} to ${username}: could not create enough space.`);
            return false;
        }
    }

    await bot.lookAt(player.position);
    let given = false;
    const onPlayerCollect = (collector, collected) => {
        if (collector?.username === username && collected?.position &&
            collected.position.distanceTo(bot.entity.position) <= 8) {
            given = true;
        }
    };

    // Register before dropping the item: players can collect it immediately.
    bot.on('playerCollect', onPlayerCollect);
    try {
        const discarded = await discard(bot, itemType, num);
        if (!discarded) return false;

        const deadline = Date.now() + 5000;
        while (!given && !bot.interrupt_code && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (given) {
            log(bot, `${username} received ${itemType}.`);
            return true;
        }
        log(bot, `Failed to give ${itemType} to ${username}: the player did not collect it.`);
        return false;
    } finally {
        bot.removeListener('playerCollect', onPlayerCollect);
    }
}

export async function goToPlayer(bot, username, distance=3) {
    /**
     * Navigate to the given player.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} username, the username of the player to navigate to.
     * @param {number} distance, the goal distance to the player.
     * @returns {Promise<boolean>} true if the player was found, false otherwise.
     * @example
     * await skills.goToPlayer(bot, "player");
     **/
    if (bot.username === username) {
        log(bot, `You are already at ${username}.`);
        return true;
    }
    if (bot.modes.isOn('cheat')) {
        bot.chat('/tp @s ' + username);
        log(bot, `Teleported to ${username}.`);
        return true;
    }

    const player = bot.players?.[username]?.entity;
    if (!player) {
        log(bot, `Could not find ${username}.`);
        return false;
    }

    const temporarilyPaused = [];
    for (const mode of ['self_defense', 'cowardice']) {
        if (!bot.modes.isPaused?.(mode)) {
            bot.modes.pause(mode);
            temporarilyPaused.push(mode);
        }
    }

    try {
        distance = Math.max(Number.isFinite(distance) ? distance : 3, 0.5);
        const goal = new pf.goals.GoalFollow(player, distance);
        const reached = await goToGoal(bot, goal);
        if (!reached) {
            log(bot, `Could not reach ${username}.`);
            return false;
        }

        log(bot, `You have reached ${username}.`);
        return true;
    } finally {
        for (const mode of temporarilyPaused) bot.modes.unpause(mode);
    }
}

export async function followPlayer(bot, username, distance=4) {
    /**
     * Follow a player until interrupted.
     * @param {MinecraftBot} bot
     * @param {string} username
     * @param {number} distance
     * @returns {Promise<boolean>}
     */
    const player = bot.players?.[username]?.entity;
    if (!player) return false;

    const move = new pf.Movements(bot);
    move.digCost = 10;
    bot.pathfinder.setMovements(move);

    const temporarilyPaused = new Set();
    const pauseTemporarily = mode => {
        if (!bot.modes.isPaused?.(mode)) {
            bot.modes.pause(mode);
            temporarilyPaused.add(mode);
        }
    };
    const resumeTemporarily = mode => {
        if (temporarilyPaused.delete(mode)) bot.modes.unpause(mode);
    };

    let doorCheckInterval = startDoorInterval(bot);
    try {
        bot.pathfinder.setGoal(new pf.goals.GoalFollow(player, distance), true);
        log(bot, `You are now actively following player ${username}.`);

        while (!bot.interrupt_code && player.isValid !== false) {
            await new Promise(resolve => setTimeout(resolve, 500));
            const distanceFromPlayer = bot.entity.position.distanceTo(player.position);

            const teleportDistance = 100;
            const ignoreModesDistance = 30;
            const nearbyDistance = distance + 2;

            if (distanceFromPlayer > teleportDistance && bot.modes.isOn('cheat')) {
                await goToPlayer(bot, username);
            }

            if (distanceFromPlayer > ignoreModesDistance) {
                pauseTemporarily('item_collecting');
                pauseTemporarily('hunting');
                pauseTemporarily('torch_placing');
            } else {
                resumeTemporarily('item_collecting');
                resumeTemporarily('hunting');
                resumeTemporarily('torch_placing');
            }

            if (distanceFromPlayer <= nearbyDistance) {
                if (doorCheckInterval) {
                    clearInterval(doorCheckInterval);
                    doorCheckInterval = null;
                }
                pauseTemporarily('unstuck');
                pauseTemporarily('elbow_room');
            } else {
                if (!doorCheckInterval) doorCheckInterval = startDoorInterval(bot);
                resumeTemporarily('unstuck');
                resumeTemporarily('elbow_room');
            }
        }
        return !bot.interrupt_code;
    } finally {
        if (doorCheckInterval) clearInterval(doorCheckInterval);
        bot.pathfinder.stop();
        bot.pathfinder.setGoal(null);
        bot.clearControlStates?.();
        for (const mode of temporarilyPaused) bot.modes.unpause(mode);
    }
}

export async function goToPosition(bot, x, y, z, min_distance=2) {
    /**
     * Navigate to the given position.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate to navigate to. If null, the bot's current x coordinate will be used.
     * @param {number} y, the y coordinate to navigate to. If null, the bot's current y coordinate will be used.
     * @param {number} z, the z coordinate to navigate to. If null, the bot's current z coordinate will be used.
     * @param {number} min_distance, the distance to keep from the position. Defaults to 2.
     * @returns {Promise<boolean>} true if the position was reached, false otherwise.
     * @example
     * let position = world.world.getNearestBlock(bot, "oak_log", 64).position;
     * await skills.goToPosition(bot, position.x, position.y, position.x + 20);
     **/
    if (x == null || y == null || z == null) {
        log(bot, `Missing coordinates, given x:${x} y:${y} z:${z}`);
        return false;
    }
    if (bot.modes.isOn('cheat')) {
        bot.chat('/tp @s ' + x + ' ' + y + ' ' + z);
        log(bot, `Teleported to ${x}, ${y}, ${z}.`);
        return true;
    }

    const curPos = bot.entity.position;
    const distToTarget = Math.sqrt((x - curPos.x)**2 + (z - curPos.z)**2);

    // For long distances (>50 blocks), skip pathfinder entirely and use directWalk in segments
    // Pathfinder times out / gets stuck on long distances
    if (distToTarget > 50) {
        log(bot, `Long distance (${Math.round(distToTarget)} blocks), using direct walking in segments.`);
        // Walk in 20-block segments toward target, using directWalkToGoal for each
        let segCount = 0;
        const maxSegs = 100;
        while (segCount < maxSegs) {
            if (bot.interrupt_code) return false;
            const cur = bot.entity.position;
            const dx = x - cur.x, dy = y - cur.y, dz = z - cur.z;
            const d = Math.sqrt(dx*dx + dz*dz);
            const distance3D = Math.sqrt(dx*dx + dy*dy + dz*dz);
            if (distance3D <= min_distance + 2) {
                log(bot, `Reached ${x.toFixed(0)}, ${y.toFixed(0)}, ${z.toFixed(0)}.`);
                return true;
            }
            if (d <= min_distance) {
                log(bot, `Long-distance route reached the target's horizontal area but remains ${Math.round(Math.abs(dy))} blocks away vertically.`);
                return false;
            }
            // Walk in bounded segments toward the destination without reversing when already nearby.
            const segLen = Math.min(20, Math.max(0, d - min_distance));
            const segX = cur.x + (dx / d) * segLen;
            const segZ = cur.z + (dz / d) * segLen;
            const segY = Math.floor(cur.y); // stay at current Y level
            segCount++;
            log(bot, `Segment ${segCount}: walking to (${segX.toFixed(0)}, ${segY}, ${segZ.toFixed(0)}), ${Math.round(d)} blocks total remaining.`);
            const segmentReached = await directWalkToGoal(bot, new pf.goals.GoalNear(segX, segY, segZ, 3));
            if (!segmentReached || bot.interrupt_code) {
                log(bot, `Long-distance navigation stopped after segment ${segCount}.`);
                return false;
            }
        }
        const finalDist = bot.entity.position.distanceTo(new Vec3(x, y, z));
        if (finalDist <= min_distance + 5) {
            log(bot, `Reached ${x.toFixed(0)}, ${y.toFixed(0)}, ${z.toFixed(0)}.`);
            return true;
        }
        log(bot, `Stopped ${Math.round(finalDist)} blocks from target after ${segCount} segments.`);
        return false;
    }

    // Short distance: use pathfinder (non-destructive first via goToGoal)
    const checkDigProgress = () => {
        if (bot.targetDigBlock) {
            const targetBlock = bot.targetDigBlock;
            const itemId = bot.heldItem ? bot.heldItem.type : null;
            if (!targetBlock.canHarvest(itemId)) {
                log(bot, `Cannot break ${targetBlock.name} with current tools.`);
                bot.pathfinder.stop();
                bot.stopDigging();
            }
        }
    };

    const progressInterval = setInterval(checkDigProgress, 1000);

    try {
        await goToGoal(bot, new pf.goals.GoalNear(x, y, z, min_distance));
        clearInterval(progressInterval);
        const distance = bot.entity.position.distanceTo(new Vec3(x, y, z));
        if (distance <= min_distance + 2) {
            log(bot, `Reached ${x.toFixed(0)}, ${y.toFixed(0)}, ${z.toFixed(0)}.`);
            return true;
        } else {
            log(bot, `Stopped ${Math.round(distance)} blocks from ${x.toFixed(0)}, ${y.toFixed(0)}, ${z.toFixed(0)}.`);
            return false;
        }
    } catch (err) {
        log(bot, `Navigation stopped: ${err.message}.`);
        clearInterval(progressInterval);
        bot.pathfinder.stop();
        return false;
    }
}

export async function goToNearestBlock(bot, blockType,  min_distance=2, range=64) {
    /**
     * Navigate to the nearest block of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} blockType, the type of block to navigate to.
     * @param {number} min_distance, the distance to keep from the block. Defaults to 2.
     * @param {number} range, the range to look for the block. Defaults to 64.
     * @returns {Promise<boolean>} true if the block was reached, false otherwise.
     * @example
     * await skills.goToNearestBlock(bot, "oak_log", 64, 2);
     * **/
    const MAX_RANGE = 512;
    if (range > MAX_RANGE) {
        log(bot, `Maximum search range capped at ${MAX_RANGE}. `);
        range = MAX_RANGE;
    }
    let block = null;
    if (blockType === 'water' || blockType === 'lava') {
        let blocks = world.getNearestBlocksWhere(bot, block => block.name === blockType && block.metadata === 0, range, 1);
        if (blocks.length === 0) {
            log(bot, `Could not find any source ${blockType} in ${range} blocks, looking for uncollectable flowing instead...`);
            blocks = world.getNearestBlocksWhere(bot, block => block.name === blockType, range, 1);
        }
        block = blocks[0];
    }
    else {
        block = world.getNearestBlock(bot, blockType, range);
    }
    if (!block) {
        log(bot, `Could not find any ${blockType} in ${range} blocks.`);
        return false;
    }
    log(bot, `Found ${blockType} at ${block.position}. Navigating...`);
    return await goToPosition(bot, block.position.x, block.position.y, block.position.z, min_distance);
}

export async function goToNearestEntity(bot, entityType, min_distance=2, range=64) {
    /**
     * Navigate to the nearest entity of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} entityType, the type of entity to navigate to.
     * @param {number} min_distance, the distance to keep from the entity. Defaults to 2.
     * @param {number} range, the range to look for the entity. Defaults to 64.
     * @returns {Promise<boolean>} true if the entity was reached, false otherwise.
     **/
    let entity = world.getNearestEntityWhere(bot, entity => entity.name === entityType, range);
    if (!entity) {
        log(bot, `Could not find any ${entityType} in ${range} blocks.`);
        return false;
    }
    let distance = bot.entity.position.distanceTo(entity.position);
    log(bot, `Found ${entityType} ${distance} blocks away.`);
    return await goToPosition(bot, entity.position.x, entity.position.y, entity.position.z, min_distance);
}


const _doorIntervals = new WeakMap();
function startDoorInterval(bot) {
    /**
     * Start helper interval that opens nearby doors if the bot is stuck.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {number} the interval id.
     **/
    const previousInterval = _doorIntervals.get(bot);
    if (previousInterval) clearInterval(previousInterval);
    let prev_pos = bot.entity.position.clone();
    let prev_check = Date.now();
    let stuck_time = 0;


    const doorCheckInterval = setInterval(() => {
        const now = Date.now();
        if (bot.entity.position.distanceTo(prev_pos) >= 0.1) {
            stuck_time = 0;
        } else {
            stuck_time += now - prev_check;
        }
        
        if (stuck_time > 1200) {
            // shuffle positions so we're not always opening the same door
            const positions = [
                bot.entity.position.clone(),
                bot.entity.position.offset(0, 0, 1),
                bot.entity.position.offset(0, 0, -1), 
                bot.entity.position.offset(1, 0, 0),
                bot.entity.position.offset(-1, 0, 0),
            ]
            let elevated_positions = positions.map(position => position.offset(0, 1, 0));
            positions.push(...elevated_positions);
            positions.push(bot.entity.position.offset(0, 2, 0)); // above head
            positions.push(bot.entity.position.offset(0, -1, 0)); // below feet
            
            let currentIndex = positions.length;
            while (currentIndex != 0) {
                let randomIndex = Math.floor(Math.random() * currentIndex);
                currentIndex--;
                [positions[currentIndex], positions[randomIndex]] = [
                positions[randomIndex], positions[currentIndex]];
            }
            
            for (let position of positions) {
                let block = bot.blockAt(position);
                if (block && block.name &&
                    !block.name.includes('iron') &&
                    (block.name.includes('door') ||
                     block.name.includes('fence_gate') ||
                     block.name.includes('trapdoor'))) 
                {
                    bot.activateBlock(block).catch(error => log(bot, `Could not activate nearby door: ${error.message}.`));
                    break;
                }
            }
            stuck_time = 0;
        }
        prev_pos = bot.entity.position.clone();
        prev_check = now;
    }, 200);
    _doorIntervals.set(bot, doorCheckInterval);
    return doorCheckInterval;
}

export async function goToGoal(bot, goal) {
    /**
     * Navigate to the given goal. Tries pathfinder first with a short timeout,
     * then falls back to direct walking toward the goal.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {pf.goals.Goal} goal, the goal to navigate to.
     **/

    // Try NON-DESTRUCTIVE pathfinding first - this is the priority
    const nonDestructiveMovements = new pf.Movements(bot);
    nonDestructiveMovements.allow1by1towers = false;
    nonDestructiveMovements.canDig = false; // first attempt must not damage the world
    nonDestructiveMovements.canPlaceOn = false;
    nonDestructiveMovements.placeCost = 100; // don't build temporary paths during ordinary travel

    const pathfind_timeout = 3000; // 3 second pathfinding timeout

    // STEP 1: Try non-destructive pathfinding first (priority)
    const ndResult = await bot.pathfinder.getPathTo(nonDestructiveMovements, goal, pathfind_timeout);
    if (ndResult.status === 'success' && ndResult.path.length === 0) return true;
    if (ndResult.status === 'success' && ndResult.path.length > 0) {
        log(bot, `Found non-destructive path (${ndResult.path.length} nodes).`);
        bot.pathfinder.setMovements(nonDestructiveMovements);
        const doorCheckInterval = startDoorInterval(bot);
        const gotoTimeout = 10000;
        let timedOut = false;
        try {
            const gotoPromise = bot.pathfinder.goto(goal);
            let timeoutId;
            const timeoutPromise = new Promise((_, reject) => {
                timeoutId = setTimeout(() => { timedOut = true; reject(new Error('goto timeout')); }, gotoTimeout);
            });
            try {
                await Promise.race([gotoPromise, timeoutPromise]);
            } finally {
                clearTimeout(timeoutId);
            }
            clearInterval(doorCheckInterval);
            return true;
        } catch (err) {
            clearInterval(doorCheckInterval);
            bot.pathfinder.stop();
            if (timedOut) {
                log(bot, 'Non-destructive path hung, trying direct walk.');
                return await directWalkToGoal(bot, goal);
            }
            throw err;
        }
    }

    // STEP 2: Non-destructive failed, try destructive pathfinding (can break blocks)
    const destructiveMovements = new pf.Movements(bot);
    destructiveMovements.canDig = true;
    destructiveMovements.canPlaceOn = false;
    destructiveMovements.allow1by1towers = false;
    destructiveMovements.digCost = 8; // only break terrain when a detour is not viable
    const dResult = await bot.pathfinder.getPathTo(destructiveMovements, goal, pathfind_timeout);
    if (dResult.status === 'success' && dResult.path.length === 0) return true;
    if (dResult.status === 'success' && dResult.path.length > 0) {
        log(bot, `Found destructive path (${dResult.path.length} nodes).`);
        bot.pathfinder.setMovements(destructiveMovements);
        const doorCheckInterval = startDoorInterval(bot);
        const gotoTimeout = 10000;
        let timedOut = false;
        try {
            const gotoPromise = bot.pathfinder.goto(goal);
            let timeoutId;
            const timeoutPromise = new Promise((_, reject) => {
                timeoutId = setTimeout(() => { timedOut = true; reject(new Error('goto timeout')); }, gotoTimeout);
            });
            try {
                await Promise.race([gotoPromise, timeoutPromise]);
                return true;
            } finally {
                clearTimeout(timeoutId);
                clearInterval(doorCheckInterval);
            }
        } catch (err) {
            clearInterval(doorCheckInterval);
            bot.pathfinder.stop();
            if (timedOut) {
                log(bot, 'Destructive path hung, trying direct walk.');
                return await directWalkToGoal(bot, goal);
            }
            throw err;
        }
    }

    // STEP 3: All pathfinding failed - fall back to direct walking
    log(bot, 'All pathfinding failed, using direct walking.');
    return await directWalkToGoal(bot, goal);
}

/**
 * Walk directly toward a goal without using the pathfinder.
 * Digs through breakable blocks, jumps over 1-block obstacles.
 * @param {MinecraftBot} bot
 * @param {pf.goals.Goal} goal - typically a GoalNear
 */
async function directWalkToGoal(bot, goal) {
    /**
     * Walk directly toward a goal without pathfinder interference.
     * Uses bot.lookAt + controlState forward/jump.
     */
    let tx = goal.x, ty = goal.y, tz = goal.z;
    if (tx === undefined && goal.goal) { tx = goal.goal.x; ty = goal.goal.y; tz = goal.goal.z; }
    if (tx === undefined || ty === undefined || tz === undefined) {
        log(bot, 'directWalk: no valid target.');
        return false;
    }

    const tolerance = Number.isFinite(goal.range) ? Math.max(0, goal.range) : 3;
    const maxTimeMs = 120000; // 2 minutes max
    const startTime = Date.now();
    let stuckCount = 0;

    try {
        // Stop pathfinder and clear its goal before manually steering. The pathfinder's
        // physicsTick listener becomes inert with no goal; keep other plugin listeners intact.
        bot.pathfinder.stop();
        await new Promise(resolve => setTimeout(resolve, 100));
        bot.pathfinder.setGoal(null);
        bot.clearControlStates?.();
        await new Promise(resolve => setTimeout(resolve, 200));

        // The direct-walk fallback must not tunnel through player builds, storage, farms,
        // or terrain blocks. Only clear lightweight vegetation and snow.
        const safeToDig = new Set([
            'short_grass', 'tall_grass', 'fern', 'large_fern', 'dead_bush',
            'snow', 'snow_layer'
        ]);

        while (Date.now() - startTime < maxTimeMs) {
        if (bot.interrupt_code) {
            bot.clearControlStates?.();
            log(bot, 'directWalk: interrupted; stopping movement.');
            return false;
        }
        const cur = bot.entity.position;
        const dx = tx - cur.x, dy = ty - cur.y, dz = tz - cur.z;
        const distXZ = Math.sqrt(dx*dx + dz*dz);
        const distanceToGoal = Math.sqrt(dx*dx + dy*dy + dz*dz);
        if (distanceToGoal <= tolerance) {
            bot.controlState.forward = false;
            log(bot, `directWalk reached target at ${cur.floored()}.`);
            return true;
        }
        if (distXZ < 0.001) {
            log(bot, `directWalk cannot reach a target ${dy >= 0 ? 'above' : 'below'} without a horizontal approach.`);
            return false;
        }

        // Face target using bot.look (yaw only, pitch 0)
        const yaw = Math.atan2(-dx, -dz);
        await bot.look(yaw, 0, true); // force=true to set immediately
        if (bot.interrupt_code) return false;

        // Check ahead for safe-to-clear vegetation only
        const dirX = dx / distXZ, dirZ = dz / distXZ;
        const aheadX = Math.floor(cur.x + dirX * 1.5);
        const aheadZ = Math.floor(cur.z + dirZ * 1.5);
        const fy = Math.floor(cur.y);

        // Clear a lightweight plant at head level only
        const headB = bot.blockAt(new Vec3(aheadX, fy + 1, aheadZ));
        if (headB && safeToDig.has(headB.name)) {
            try { await bot.dig(headB, true); await new Promise(r => setTimeout(r, 500)); continue; } catch(e) {}
        }
        // Clear a lightweight plant at feet level only  
        if (bot.interrupt_code) return false;
        const feetB = bot.blockAt(new Vec3(aheadX, fy, aheadZ));
        if (feetB && safeToDig.has(feetB.name)) {
            try { await bot.dig(feetB, true); await new Promise(r => setTimeout(r, 500)); continue; } catch(e) {}
        }

        // Walk forward with jump if blocked, in water, or going uphill
        if (bot.interrupt_code) return false;
        const isBlocked = (headB && headB.name !== 'air' && headB.name !== 'water' && !safeToDig.has(headB.name)) ||
            (feetB && feetB.name !== 'air' && feetB.name !== 'water' && !safeToDig.has(feetB.name));
        const inLiquid = bot.entity.isInWater || bot.entity.isInLava;
        // Jump over a lightweight block/step; do not break it unless it is in safeToDig.
        const stepUp = feetB && safeToDig.has(feetB.name) && bot.entity.onGround;
        bot.controlState.forward = true;
        bot.controlState.sprint = true; // run instead of walk - 40% faster
        if (isBlocked || inLiquid || stepUp) {
            bot.controlState.jump = true;
        }
        await new Promise(r => setTimeout(r, 500));
        if (bot.interrupt_code) {
            bot.clearControlStates?.();
            return false;
        }
        bot.controlState.forward = false;
        bot.controlState.sprint = false;
        bot.controlState.jump = false;
        // In water, keep jumping to swim to surface
        if (inLiquid) {
            bot.controlState.jump = true;
            await new Promise(r => setTimeout(r, 300));
            bot.controlState.jump = false;
        }

        // Stuck detection
        const newCur = bot.entity.position;
        const moved = cur.distanceTo(newCur);
        if (moved < 0.2) {
            stuckCount++;
            log(bot, `directWalk stuck (${stuckCount}), dist=${distXZ.toFixed(0)}`);
            if (stuckCount >= 2) {
                // Strafe around obstacle
                const side = stuckCount % 2 === 0 ? 'left' : 'right';
                const perpYaw = yaw + (side === 'left' ? Math.PI/2 : -Math.PI/2);
                await bot.look(perpYaw, 0, true);
                if (bot.interrupt_code) return false;
                bot.controlState.forward = true;
                bot.controlState[side] = true;
                bot.controlState.jump = true;
                for (let t = 0; t < 800; t += 50) {
                    await new Promise(r => setTimeout(r, 50));
                    if (bot.interrupt_code) return false;
                }
                bot.controlState.forward = false;
                bot.controlState[side] = false;
                bot.controlState.jump = false;
                stuckCount = 0;
            } else {
                bot.controlState.jump = true;
                await new Promise(r => setTimeout(r, 500));
                bot.controlState.jump = false;
            }
        } else {
            stuckCount = 0;
        }
    }
    bot.controlState.forward = false;
    bot.controlState.jump = false;
    const remaining = Math.sqrt((tx - bot.entity.position.x)**2 + (tz - bot.entity.position.z)**2);
    log(bot, `directWalk timed out, ${remaining.toFixed(0)} blocks remaining.`);
    return false;
    } finally {
        // Never leave manual movement controls held, including on cancellation/errors.
        bot.clearControlStates?.();
    }
}

export async function moveAway(bot, distance) {
    /**
     * Move in a random direction using direct movement (no pathfinder).
     * @param {MinecraftBot} bot
     * @param {number} distance
     * @returns {Promise<boolean>} true if the bot moved.
     */
    const start = bot.entity.position.clone();
    const angle = Math.random() * Math.PI * 2;
    try {
        await bot.look(angle, 0, true);
        const moveTimeMs = Math.min(Math.max(Number(distance) || 0, 0) * 120, 5000);
        const stepMs = 150;
        let elapsed = 0;
        bot.controlState.forward = true;

        while (elapsed < moveTimeMs && !bot.interrupt_code) {
            await new Promise(resolve => setTimeout(resolve, stepMs));
            elapsed += stepMs;
            const current = bot.entity.position;
            const ahead = bot.blockAt(new Vec3(
                current.x - Math.sin(angle) * 1.5,
                Math.floor(current.y) + 1,
                current.z - Math.cos(angle) * 1.5
            ));
            bot.controlState.jump = Boolean(ahead && ahead.name !== 'air' && ahead.name !== 'water');
        }

        const moved = bot.entity.position.distanceTo(start) > 0.2;
        log(bot, moved
            ? `Moved away from ${start.floored()} to ${bot.entity.position.floored()}.`
            : 'Could not move away from the current position.');
        return moved;
    } finally {
        bot.clearControlStates?.();
    }
}

export async function moveAwayFromEntity(bot, entity, distance=16) {
    /**
     * Move away from the given entity.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Entity} entity, the entity to move away from.
     * @param {number} distance, the distance to move away.
     * @returns {Promise<boolean>} true if the bot moved away, false otherwise.
     **/
    if (!entity?.position) return false;
    const goal = new pf.goals.GoalFollow(entity, distance);
    const invertedGoal = new pf.goals.GoalInvert(goal);
    try {
        return await goToGoal(bot, invertedGoal);
    } catch (error) {
        log(bot, `Could not move away from ${entity.name || 'the entity'}: ${error.message}.`);
        return false;
    }
}

export async function avoidEnemies(bot, distance=16) {
    /**
     * Move away from nearby hostile mobs.
     * @param {MinecraftBot} bot
     * @param {number} distance
     * @returns {Promise<boolean>}
     */
    const wasPaused = bot.modes.isPaused?.('self_preservation') || false;
    if (!wasPaused) bot.modes.pause('self_preservation');
    let moved = false;

    try {
        let enemy = world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), distance);
        while (enemy && !bot.interrupt_code) {
            const before = bot.entity.position.clone();
            const follow = new pf.goals.GoalFollow(enemy, distance + 1);
            const invertedGoal = new pf.goals.GoalInvert(follow);
            bot.pathfinder.setMovements(new pf.Movements(bot));
            const reached = await goToGoal(bot, invertedGoal);
            if (!reached) break;
            moved ||= bot.entity.position.distanceTo(before) > 0.5;

            enemy = world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), distance);
            if (enemy && bot.entity.position.distanceTo(enemy.position) < 3) {
                await attackEntity(bot, enemy, false);
            }
        }
        return !bot.interrupt_code && (!enemy || moved);
    } finally {
        bot.pathfinder.stop();
        bot.pathfinder.setGoal(null);
        bot.clearControlStates?.();
        if (!wasPaused) bot.modes.unpause('self_preservation');
    }
}

export async function stay(bot, seconds=30) {
    /**
     * Stay in the current position until interrupted. Disables all modes.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} seconds, the number of seconds to stay. Defaults to 30. -1 for indefinite.
     * @returns {Promise<boolean>} true if the bot stayed, false otherwise.
     * @example
     * await skills.stay(bot);
     **/
    bot.modes.pause('self_preservation');
    bot.modes.pause('unstuck');
    bot.modes.pause('cowardice');
    bot.modes.pause('self_defense');
    bot.modes.pause('hunting');
    bot.modes.pause('torch_placing');
    bot.modes.pause('item_collecting');
    let start = Date.now();
    while (!bot.interrupt_code && (seconds === -1 || Date.now() - start < seconds*1000)) {
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    log(bot, `Stayed for ${(Date.now() - start)/1000} seconds.`);
    return true;
}

export async function useDoor(bot, door_pos=null) {
    /**
     * Use the door at the given position.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Vec3} door_pos, the position of the door to use. If null, the nearest door will be used.
     * @returns {Promise<boolean>} true if the door was used, false otherwise.
     * @example
     * let door = world.getNearestBlock(bot, "oak_door", 16).position;
     * await skills.useDoor(bot, door);
     **/
    if (!door_pos) {
        for (let door_type of ['oak_door', 'spruce_door', 'birch_door', 'jungle_door', 'acacia_door', 'dark_oak_door',
                               'mangrove_door', 'cherry_door', 'bamboo_door', 'crimson_door', 'warped_door']) {
            door_pos = world.getNearestBlock(bot, door_type, 16).position;
            if (door_pos) break;
        }
    } else {
        door_pos = Vec3(door_pos.x, door_pos.y, door_pos.z);
    }
    if (!door_pos) {
        log(bot, `Could not find a door to use.`);
        return false;
    }

    bot.pathfinder.setGoal(new pf.goals.GoalNear(door_pos.x, door_pos.y, door_pos.z, 1));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    while (bot.pathfinder.isMoving()) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    
    let door_block = bot.blockAt(door_pos);
    await bot.lookAt(door_pos);
    if (!door_block._properties.open)
        await bot.activateBlock(door_block);
    
    bot.setControlState("forward", true);
    await new Promise((resolve) => setTimeout(resolve, 600));
    bot.setControlState("forward", false);
    await bot.activateBlock(door_block);

    log(bot, `Used door at ${door_pos}.`);
    return true;
}

export async function goToBed(bot) {
    /**
     * Sleep in the nearest bed.
     * @param {MinecraftBot} bot
     * @returns {Promise<boolean>}
     */
    const beds = bot.findBlocks({
        matching: block => block?.name?.includes('bed'),
        maxDistance: 32,
        count: 1
    });
    if (!beds?.length) {
        log(bot, 'Could not find a bed to sleep in.');
        return false;
    }

    const position = beds[0];
    const reached = await goToPosition(bot, position.x, position.y, position.z, 2);
    if (!reached || bot.entity.position.distanceTo(position) > 5) {
        log(bot, 'Could not reach the bed.');
        return false;
    }

    const bedBlock = bot.blockAt(position);
    if (!bedBlock?.name?.includes('bed')) {
        log(bot, 'The bed is no longer present at the target position.');
        return false;
    }

    const pausedByUs = !bot.modes.isPaused?.('unstuck');
    if (pausedByUs) bot.modes.pause('unstuck');
    try {
        await bot.sleep(bedBlock);
        log(bot, 'You are in bed.');
        while (bot.isSleeping && !bot.interrupt_code) {
            await new Promise(resolve => setTimeout(resolve, 500));
        }
        if (bot.interrupt_code && bot.isSleeping) await bot.wake();
        log(bot, 'You have woken up.');
        return !bot.interrupt_code;
    } catch (error) {
        log(bot, `Could not sleep in the bed: ${error.message}.`);
        return false;
    } finally {
        if (pausedByUs) bot.modes.unpause('unstuck');
    }
}

export async function tillAndSow(bot, x, y, z, seedType=null) {
    /**
     * Till the ground at a position and optionally plant seeds.
     * @param {MinecraftBot} bot
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @param {string|null} seedType
     * @returns {Promise<boolean>}
     */
    const position = new Vec3(x, y, z);
    let block = bot.blockAt(position);
    if (!block) {
        log(bot, 'Cannot till this position because its world data is not loaded.');
        return false;
    }

    if (bot.modes.isOn('cheat')) {
        let farmlandPlaced = block.name === 'farmland';
        if (!farmlandPlaced) farmlandPlaced = await placeBlock(bot, 'farmland', x, y, z);
        if (!farmlandPlaced) return false;
        if (seedType) {
            if (seedType.endsWith('seed') && !seedType.endsWith('seeds')) seedType += 's';
            if (!await placeBlock(bot, seedType, x, y + 1, z)) return false;
        }
        return true;
    }

    if (!['grass_block', 'dirt', 'farmland'].includes(block.name)) {
        log(bot, `Cannot till ${block.name}; the target must be grass_block, dirt or farmland.`);
        return false;
    }

    let above = bot.blockAt(position.offset(0, 1, 0));
    if (!above) {
        log(bot, 'Cannot till this position because the block above is not loaded.');
        return false;
    }
    if (above.name !== 'air' && above.name !== 'cave_air' && above.name !== 'void_air') {
        if (block.name === 'farmland') {
            log(bot, `Land is already farmed with ${above.name}.`);
            return true;
        }
        if (!await breakBlockAt(bot, x, y + 1, z)) {
            log(bot, 'Cannot break the block above the farmland.');
            return false;
        }
    }

    if (bot.entity.position.distanceTo(block.position) > 4.5) {
        const reached = await goToGoal(bot, new pf.goals.GoalNear(x, y, z, 4));
        if (!reached || bot.entity.position.distanceTo(block.position) > 5.5) {
            log(bot, 'Could not reach the farmland position.');
            return false;
        }
    }

    block = bot.blockAt(position);
    if (!block) return false;
    if (block.name !== 'farmland') {
        const hoe = bot.inventory.items().find(item => item.name.includes('hoe'));
        const toEquip = hoe?.name || 'diamond_hoe';
        if (!await equip(bot, toEquip)) {
            log(bot, 'Cannot till; no hoe is available.');
            return false;
        }
        await bot.activateBlock(block);
        const tillDeadline = Date.now() + 1500;
        let tilled = false;
        while (Date.now() < tillDeadline) {
            const observed = bot.blockAt(position);
            if (observed?.name === 'farmland') {
                tilled = true;
                break;
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (!tilled) {
            log(bot, 'The server did not confirm that the land was tilled.');
            return false;
        }
        log(bot, `Tilled block x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}.`);
    }

    if (seedType) {
        if (seedType.endsWith('seed') && !seedType.endsWith('seeds')) seedType += 's';
        if (!await equip(bot, seedType)) {
            log(bot, `No ${seedType} to plant.`);
            return false;
        }

        const farmland = bot.blockAt(position);
        if (!farmland || farmland.name !== 'farmland') return false;
        await bot.activateBlock(farmland);
        const plantDeadline = Date.now() + 1500;
        while (Date.now() < plantDeadline) {
            const planted = bot.blockAt(position.offset(0, 1, 0));
            if (planted && planted.name !== 'air' && planted.name !== 'cave_air') {
                log(bot, `Planted ${seedType} at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}.`);
                return true;
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        log(bot, `The server did not confirm planting ${seedType}.`);
        return false;
    }
    return true;
}

export async function activateNearestBlock(bot, type) {
    /**
     * Activate the nearest block of a given type.
     * @param {MinecraftBot} bot
     * @param {string} type
     * @returns {Promise<boolean>}
     */
    const block = world.getNearestBlock(bot, type, 16);
    if (!block) {
        log(bot, `Could not find any ${type} to activate.`);
        return false;
    }
    if (bot.entity.position.distanceTo(block.position) > 4.5) {
        const reached = await goToGoal(bot, new pf.goals.GoalNear(
            block.position.x, block.position.y, block.position.z, 4));
        if (!reached || bot.entity.position.distanceTo(block.position) > 5.5) {
            log(bot, `Could not reach the ${type}.`);
            return false;
        }
    }
    const currentBlock = bot.blockAt(block.position);
    if (!currentBlock || currentBlock.type !== block.type) {
        log(bot, `The ${type} changed before it could be activated.`);
        return false;
    }
    try {
        await bot.activateBlock(currentBlock);
        log(bot, `Activated ${type} at x:${block.position.x.toFixed(1)}, y:${block.position.y.toFixed(1)}, z:${block.position.z.toFixed(1)}.`);
        return true;
    } catch (error) {
        log(bot, `Could not activate ${type}: ${error.message}.`);
        return false;
    }
}

/**
 * Helper function to find and navigate to a villager for trading
 * @param {MinecraftBot} bot - reference to the minecraft bot
 * @param {number} id - the entity id of the villager
 * @returns {Promise<Object|null>} the villager entity if found and reachable, null otherwise
 */
async function findAndGoToVillager(bot, id) {
    const entityId = String(id);
    let entity = bot.entities?.[entityId];

    if (!entity) {
        log(bot, `Cannot find villager with id ${entityId}`);
        const nearby = world.getNearbyEntities(bot, 16);
        const villagers = nearby.filter(candidate => candidate.name === 'villager');
        if (villagers.length === 0) {
            log(bot, 'No villagers found nearby.');
        } else {
            const list = villagers.map(candidate => {
                const description = candidate.metadata?.[16] === 1
                    ? 'baby villager'
                    : world.getVillagerProfession(candidate);
                return `${candidate.id}: ${description}`;
            });
            log(bot, `Available villagers:\n${list.join('\n')}`);
        }
        return null;
    }

    const villagerType = bot.registry?.entitiesByName?.villager?.id;
    if (!entity.position || (villagerType != null && entity.entityType !== villagerType)) {
        log(bot, 'The requested entity is not a valid villager.');
        return null;
    }
    if (entity.metadata?.[16] === 1) {
        log(bot, 'This villager is a baby and cannot trade.');
        return null;
    }

    if (bot.entity.position.distanceTo(entity.position) > 4) {
        log(bot, `Villager is ${bot.entity.position.distanceTo(entity.position).toFixed(1)} blocks away, moving closer...`);
        const pausedByUs = !bot.modes.isPaused?.('unstuck');
        if (pausedByUs) bot.modes.pause('unstuck');
        try {
            const reached = await goToGoal(bot, new pf.goals.GoalFollow(entity, 2));
            entity = bot.entities?.[entityId];
            if (!reached || !entity?.position || bot.entity.position.distanceTo(entity.position) > 4.5) {
                log(bot, 'Could not reach the villager; it may have moved or become unreachable.');
                return null;
            }
        } catch (error) {
            log(bot, `Failed to reach villager: ${error.message}.`);
            return null;
        } finally {
            if (pausedByUs) bot.modes.unpause('unstuck');
        }
    }

    // Re-resolve after movement so callers never open a stale entity window.
    entity = bot.entities?.[entityId];
    return entity?.position ? entity : null;
}

/**
 * Show available trades for a specified villager
 * @param {MinecraftBot} bot - reference to the minecraft bot
 * @param {number} id - the entity id of the villager to show trades for
 * @returns {Promise<boolean>} true if trades were shown successfully, false otherwise
 * @example
 * await skills.showVillagerTrades(bot, "123");
 */
export async function showVillagerTrades(bot, id) {
    const villagerEntity = await findAndGoToVillager(bot, id);
    if (!villagerEntity) return false;

    let villager = null;
    try {
        villager = await bot.openVillager(villagerEntity);
        if (!villager?.trades || villager.trades.length === 0) {
            log(bot, 'This villager has no trades available; it may be sleeping or not have a profession.');
            return false;
        }

        log(bot, `Villager has ${villager.trades.length} available trades:`);
        stringifyTrades(bot, villager.trades).forEach((trade, i) => {
            const tradeInfo = `${i + 1}: ${trade}`;
            console.log(tradeInfo);
            log(bot, tradeInfo);
        });
        return true;
    } catch (error) {
        log(bot, `Failed to open villager trading interface: ${error.message}.`);
        return false;
    } finally {
        if (villager?.close) {
            try { await villager.close(); }
            catch (error) { log(bot, `Could not close villager trading window: ${error.message}.`); }
        }
    }
}

/**
 * Trade with a specified villager
 * @param {MinecraftBot} bot - reference to the minecraft bot
 * @param {number} id - the entity id of the villager to trade with
 * @param {number} index - the index (1-based) of the trade to execute
 * @param {number} count - how many times to execute the trade (optional)
 * @returns {Promise<boolean>} true if trade was successful, false otherwise
 * @example
 * await skills.tradeWithVillager(bot, "123", "1", "2");
 */
export async function tradeWithVillager(bot, id, index, count=1) {
    const villagerEntity = await findAndGoToVillager(bot, id);
    if (!villagerEntity) return false;

    const tradeIndex = Number(index) - 1;
    const requestedCount = Math.floor(Number(count));
    if (!Number.isInteger(tradeIndex) || tradeIndex < 0 ||
        !Number.isFinite(requestedCount) || requestedCount < 1) {
        log(bot, 'Invalid trade index or trade count.');
        return false;
    }

    let villager = null;
    try {
        villager = await bot.openVillager(villagerEntity);
        if (!villager?.trades || villager.trades.length === 0) {
            log(bot, 'This villager has no trades available; it may be sleeping or not have a profession.');
            return false;
        }

        const trade = villager.trades[tradeIndex];
        if (!trade) {
            log(bot, `Trade ${index} not found. This villager has ${villager.trades.length} trades available.`);
            return false;
        }
        if (trade.disabled) {
            log(bot, `Trade ${index} is currently disabled.`);
            return false;
        }

        const maxUses = Number(trade.maximumNbTradeUses) - Number(trade.nbTradeUses);
        const actualCount = Math.min(requestedCount, Number.isFinite(maxUses) ? maxUses : 0);
        if (actualCount < 1) {
            log(bot, `Trade ${index} has been used to its maximum limit.`);
            return false;
        }

        if (!hasResources(villager.slots, trade, actualCount)) {
            log(bot, `Not enough resources to execute trade ${index} ${actualCount} time(s).`);
            return false;
        }

        const item2 = trade.inputItem2 ? `${stringifyItem(bot, trade.inputItem2)} ` : '';
        log(bot, `Trading ${stringifyItem(bot, trade.inputItem1)} ${item2}for ${stringifyItem(bot, trade.outputItem)}...`);
        try {
            await bot.trade(villager, tradeIndex, actualCount);
            log(bot, `Successfully traded ${actualCount} time(s).`);
            return true;
        } catch (error) {
            log(bot, `Trade execution failed: ${error.message}.`);
            return false;
        }
    } catch (error) {
        log(bot, `Failed to open villager trading interface: ${error.message}.`);
        return false;
    } finally {
        if (villager?.close) {
            try { await villager.close(); }
            catch (error) { log(bot, `Could not close villager trading window: ${error.message}.`); }
        }
    }
}

function hasResources(window, trade, count) {
    const first = enough(trade.inputItem1, count);
    const second = !trade.inputItem2 || enough(trade.inputItem2, count);
    return first && second;

    function enough(item, count) {
        let c = 0;
        window.forEach((element) => {
            if (element && element.type === item.type && element.metadata === item.metadata) {
                c += element.count;
            }
        });
        return c >= item.count * count;
    }
}

function stringifyTrades(bot, trades) {
    return trades.map((trade) => {
        let text = stringifyItem(bot, trade.inputItem1);
        if (trade.inputItem2) text += ` & ${stringifyItem(bot, trade.inputItem2)}`;
        if (trade.disabled) text += ' x '; else text += ' » ';
        text += stringifyItem(bot, trade.outputItem);
        return `(${trade.nbTradeUses}/${trade.maximumNbTradeUses}) ${text}`;
    });
}

function stringifyItem(bot, item) {
    if (!item) return 'nothing';
    let text = `${item.count} ${item.displayName}`;
    if (item.nbt && item.nbt.value) {
        const ench = item.nbt.value.ench;
        const StoredEnchantments = item.nbt.value.StoredEnchantments;
        const Potion = item.nbt.value.Potion;
        const display = item.nbt.value.display;

        if (Potion) text += ` of ${Potion.value.replace(/_/g, ' ').split(':')[1] || 'unknown type'}`;
        if (display) text += ` named ${display.value.Name.value}`;
        if (ench || StoredEnchantments) {
            text += ` enchanted with ${(ench || StoredEnchantments).value.value.map((e) => {
                const lvl = e.lvl.value;
                const id = e.id.value;
                return bot.registry.enchantments[id].displayName + ' ' + lvl;
            }).join(' ')}`;
        }
    }
    return text;
}

export async function digDown(bot, distance = 10) {
    /**
     * Digs down a specified distance. Will stop if it reaches lava, water, or a fall of >=4 blocks below the bot.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {int} distance, distance to dig down.
     * @returns {Promise<boolean>} true if successfully dug all the way down.
     * @example
     * await skills.digDown(bot, 10);
     **/

    let start_block_pos = bot.blockAt(bot.entity.position).position;
    for (let i = 1; i <= distance; i++) {
        const targetBlock = bot.blockAt(start_block_pos.offset(0, -i, 0));
        let belowBlock = bot.blockAt(start_block_pos.offset(0, -i-1, 0));

        if (!targetBlock || !belowBlock) {
            log(bot, `Dug down ${i-1} blocks, but reached the end of the world.`);
            return true;
        }

        // Check for lava, water
        if (targetBlock.name === 'lava' || targetBlock.name === 'water' || 
            belowBlock.name === 'lava' || belowBlock.name === 'water') {
            log(bot, `Dug down ${i-1} blocks, but reached ${belowBlock ? belowBlock.name : '(lava/water)'}`)
            return false;
        }

        const MAX_FALL_BLOCKS = 2;
        let num_fall_blocks = 0;
        for (let j = 0; j <= MAX_FALL_BLOCKS; j++) {
            if (!belowBlock || (belowBlock.name !== 'air' && belowBlock.name !== 'cave_air')) {
                break;
            }
            num_fall_blocks++;
            belowBlock = bot.blockAt(belowBlock.position.offset(0, -1, 0));
        }
        if (num_fall_blocks > MAX_FALL_BLOCKS) {
            log(bot, `Dug down ${i-1} blocks, but reached a drop below the next block.`);
            return false;
        }

        if (targetBlock.name === 'air' || targetBlock.name === 'cave_air') {
            log(bot, 'Skipping air block');
            console.log(targetBlock.position);
            continue;
        }

        let dug = await breakBlockAt(bot, targetBlock.position.x, targetBlock.position.y, targetBlock.position.z);
        if (!dug) {
            log(bot, 'Failed to dig block at position:' + targetBlock.position);
            return false;
        }
    }
    log(bot, `Dug down ${distance} blocks.`);
    return true;
}

export async function goToSurface(bot) {
    /**
     * Get to the surface by digging straight up through breakable blocks.
     * Uses direct digging + jumping, no pathfinder.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if surface was reached.
     **/
    const unbreakable = ['stone', 'andesite', 'diorite', 'granite',  'obsidian', 'bedrock', 'deepslate', 'iron_ore', 'gold_ore', 'diamond_ore', 'emerald_ore', 'coal_ore', 'copper_ore', 'redstone_ore', 'lapis_ore', 'netherrack', 'end_stone', 'nether_bricks'];

    for (let i = 0; i < 100; i++) {
        if (bot.interrupt_code) return false;
        const pos = bot.entity.position;
        const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);

        // Check if we're at the surface: air above with sky light
        const skyCheck = bot.blockAt(new Vec3(x, y + 2, z));
        if (skyCheck && skyCheck.name === 'air' && skyCheck.skyLight > 0 && pos.y >= 62) {
            log(bot, `Reached surface at y=${y}.`);
            return true;
        }

        // Break block above head
        const aboveHead = bot.blockAt(new Vec3(x, y + 2, z));
        if (aboveHead && aboveHead.name !== 'air' && aboveHead.name !== 'water' && aboveHead.name !== 'lava') {
            if (unbreakable.includes(aboveHead.name)) {
                // Try to go around - strafe left or right and look for a breakable path
                log(bot, `Unbreakable ${aboveHead.name} above, trying to go around.`);
                const side = Math.random() > 0.5 ? 1 : -1;
                const sideBlock = bot.blockAt(new Vec3(x + side * 2, y + 2, z));
                if (sideBlock && sideBlock.name !== 'air' && !unbreakable.includes(sideBlock.name)) {
                    // There's a breakable block to the side, move there
                    await bot.lookAt(new Vec3(x + side * 3, y + 2, z));
                    bot.controlState.forward = true;
                    bot.controlState[side > 0 ? 'right' : 'left'] = true;
                    await new Promise(r => setTimeout(r, 800));
                    bot.controlState.forward = false;
                    bot.controlState[side > 0 ? 'right' : 'left'] = false;
                }
                continue; // Try next iteration from new position
            }
            try {
                await bot.dig(aboveHead, true);
                log(bot, `Dug up through ${aboveHead.name} at y=${y + 2}.`);
                await new Promise(r => setTimeout(r, 500));
                continue;
            } catch (e) {
                log(bot, `Failed to dig ${aboveHead.name}: ${e.message}`);
                continue;
            }
        }

        // Also break block at head level if it's solid
        const atHead = bot.blockAt(new Vec3(x, y + 1, z));
        if (atHead && atHead.name !== 'air' && atHead.name !== 'water' && !unbreakable.includes(atHead.name)) {
            try { await bot.dig(atHead, true); await new Promise(r => setTimeout(r, 400)); continue; } catch (e) {}
        }

        // Jump up
        bot.controlState.jump = true;
        bot.controlState.forward = true;
        await new Promise(r => setTimeout(r, 500));
        bot.controlState.jump = false;
        bot.controlState.forward = false;
        await new Promise(r => setTimeout(r, 200));
    }
    log(bot, 'goToSurface: exhausted attempts.');
    return false;
}

export async function useToolOn(bot, toolName, targetName) {
    /**
     * Equip a tool and use it on the nearest target.
     * @param {MinecraftBot} bot
     * @param {string} toolName - item name of the tool to equip, or "hand" for no tool.
     * @param {string} targetName - entity type, block type, or "nothing" for no target
     * @returns {Promise<boolean>} true if action succeeded
     */
    if (!bot.inventory.slots.find(slot => slot && slot.name === toolName) && !bot.game.gameMode === 'creative') {
        log(bot, `You do not have any ${toolName} to use.`);
        return false;
    }

    targetName = targetName.toLowerCase();
    if (targetName === 'nothing') {
        const equipped = await equip(bot, toolName);
        if (!equipped) {
            return false;
        }
        await bot.activateItem();
        log(bot, `Used ${toolName}.`);
    } else if (world.isEntityType(targetName)) {
        const entity = world.getNearestEntityWhere(bot, e => e.name === targetName, 64);
        if (!entity) {
            log(bot, `Could not find any ${targetName}.`);
            return false;
        }
        const reached = await goToPosition(bot, entity.position.x, entity.position.y, entity.position.z);
        if (!reached) {
            log(bot, `Could not reach ${targetName} to use ${toolName}.`);
            return false;
        }
        if (toolName === 'hand') {
            await bot.unequip('hand');
        }
        else {
            const equipped = await equip(bot, toolName);
            if (!equipped) return false;
        }
        await bot.useOn(entity);
        log(bot, `Used ${toolName} on ${targetName}.`);
    } else {
        let block = null;
        if (targetName === 'water' || targetName === 'lava') {
            // we want to get liquid source blocks, not flowing blocks
            // so search for blocks with metadata 0 (not flowing)
            let blocks = world.getNearestBlocksWhere(bot, block => block.name === targetName && block.metadata === 0, 64, 1);
            if (blocks.length === 0) {
                log(bot, `Could not find any source ${targetName}.`);
                return false;
            }
            block = blocks[0];
        }
        else {
            block = world.getNearestBlock(bot, targetName, 64);
        }
        if (!block) {
            log(bot, `Could not find any ${targetName}.`);
            return false;
        }
        return await useToolOnBlock(bot, toolName, block);
    }

    return true;
 }

 export async function useToolOnBlock(bot, toolName, block) {
    /**
     * Use a tool on a specific block.
     * @param {MinecraftBot} bot
     * @param {string} toolName - item name of the tool to equip, or "hand" for no tool.
     * @param {Block} block - the block reference to use the tool on.
     * @returns {Promise<boolean>} true if action succeeded
     */

    if (!block?.position) {
        log(bot, `Cannot use ${toolName}: target block has no valid position.`);
        return false;
    }
    const distance = toolName === 'water_bucket' && block.name !== 'lava' ? 1.5 : 2;
    const reached = await goToPosition(bot, block.position.x, block.position.y, block.position.z, distance);
    if (!reached || bot.entity.position.distanceTo(block.position) > distance + 1) {
        log(bot, `Could not reach ${block.name} to use ${toolName}.`);
        return false;
    }
    const currentBlock = bot.blockAt(block.position);
    if (!currentBlock || currentBlock.type !== block.type) {
        log(bot, `The target block changed before ${toolName} could be used.`);
        return false;
    }
    block = currentBlock;
    await bot.lookAt(block.position.offset(0.5, 0.5, 0.5));

    // if block in view is closer than the target block, it is in our way. try to move closer
    const viewBlocked = () => {
        const blockInView = bot.blockAtCursor(5);
        const headPos = bot.entity.position.offset(0, bot.entity.height, 0);
        return blockInView && 
            !blockInView.position.equals(block.position) && 
            blockInView.position.distanceTo(headPos) < block.position.distanceTo(headPos);
    }
    const blockInView = bot.blockAtCursor(5);
    if (viewBlocked()) {
        log(bot, `Block ${blockInView.name} is in the way, moving closer...`);
        // choose random block next to target block, go to it
        const nearbyPos = block.position.offset(Math.random() * 2 - 1, 0, Math.random() * 2 - 1);
        const repositioned = await goToPosition(bot, nearbyPos.x, nearbyPos.y, nearbyPos.z, 1);
        if (!repositioned) return false;
        await bot.lookAt(block.position.offset(0.5, 0.5, 0.5));
        if (viewBlocked()) {
            const blockInView = bot.blockAtCursor(5);
            log(bot, `Block ${blockInView.name} is in the way, not using ${toolName}.`);
            return false;
        }
    }

    const equipped = await equip(bot, toolName);

    if (!equipped) {
        log(bot, `Could not equip ${toolName}.`);
        return false;
    }
    if (toolName.includes('bucket')) {
        await bot.activateItem();
    }
    else {
        await bot.activateBlock(block);
    }
    log(bot, `Used ${toolName} on ${block.name}.`);
    return true;
 }
