use frequency_integrity::{EntryTypes, FrequencyRecipe, LinkTypes};
use hdk::prelude::*;

const RECIPE_INDEX: &str = "resonance:all-recipes";

#[derive(Serialize, Deserialize, Debug)]
pub struct RemixRecipeInput {
    pub parent_hash: ActionHash,
    pub recipe: FrequencyRecipe,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RecipeRecord {
    pub action_hash: ActionHash,
    pub recipe: FrequencyRecipe,
}

fn recipe_index_hash() -> ExternResult<EntryHash> {
    Path::from(RECIPE_INDEX).path_entry_hash()
}

fn index_recipe(action_hash: ActionHash) -> ExternResult<()> {
    create_link(
        recipe_index_hash()?,
        action_hash,
        LinkTypes::AllRecipes,
        (),
    )?;
    Ok(())
}

fn create_indexed_recipe(recipe: FrequencyRecipe) -> ExternResult<ActionHash> {
    let action_hash = create_entry(&EntryTypes::FrequencyRecipe(recipe))?;
    index_recipe(action_hash.clone())?;
    Ok(action_hash)
}

fn decode_recipe_record(record: Record) -> ExternResult<RecipeRecord> {
    let action_hash = record.signed_action.hashed.hash;
    let recipe = record
        .entry
        .to_app_option::<FrequencyRecipe>()
        .map_err(|error| wasm_error!(error))?
        .ok_or_else(|| wasm_error!(WasmErrorInner::Guest("record has no public recipe entry".into())))?;

    Ok(RecipeRecord {
        action_hash,
        recipe,
    })
}

#[hdk_extern]
pub fn create_recipe(recipe: FrequencyRecipe) -> ExternResult<ActionHash> {
    if recipe.parent_hash.is_some() {
        return Err(wasm_error!(WasmErrorInner::Guest(
            "Use remix_recipe when a parent hash is present".into()
        )));
    }
    create_indexed_recipe(recipe)
}

#[hdk_extern]
pub fn get_recipe(action_hash: ActionHash) -> ExternResult<Option<RecipeRecord>> {
    get(action_hash, GetOptions::default())?
        .map(decode_recipe_record)
        .transpose()
}

#[hdk_extern]
pub fn list_recipes(_: ()) -> ExternResult<Vec<RecipeRecord>> {
    let query = LinkQuery::try_new(recipe_index_hash()?, LinkTypes::AllRecipes)?;
    let links = get_links(query, GetStrategy::Network)?;
    let mut recipes = Vec::with_capacity(links.len());
    for link in links {
        let action_hash = ActionHash::try_from(link.target)
            .map_err(|error| wasm_error!(error))?;
        if let Some(record) = get(action_hash, GetOptions::default())? {
            recipes.push(decode_recipe_record(record)?);
        }
    }
    Ok(recipes)
}

#[hdk_extern]
pub fn remix_recipe(input: RemixRecipeInput) -> ExternResult<ActionHash> {
    if get(input.parent_hash.clone(), GetOptions::default())?.is_none() {
        return Err(wasm_error!(WasmErrorInner::Guest(
            "The remix parent recipe was not found".into()
        )));
    }

    let mut recipe = input.recipe;
    recipe.parent_hash = Some(input.parent_hash.clone());
    let action_hash = create_indexed_recipe(recipe)?;
    create_link(
        input.parent_hash,
        action_hash.clone(),
        LinkTypes::RecipeRemix,
        (),
    )?;
    Ok(action_hash)
}
