use hdi::prelude::*;

pub const MIN_FREQUENCY_HZ: f64 = 20.0;
pub const MAX_FREQUENCY_HZ: f64 = 20_000.0;
pub const MAX_BINAURAL_OFFSET_HZ: f64 = 100.0;
pub const MAX_SEGMENTS: usize = 64;

#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct FrequencyRecipe {
    pub title: String,
    pub language: String,
    pub tags: Vec<String>,
    pub parent_hash: Option<ActionHash>,
    pub binaural_offset_hz: Option<f64>,
    pub segments: Vec<FrequencySegment>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct FrequencySegment {
    pub hz: f64,
    pub duration_sec: u32,
    pub fade_in_sec: f32,
    pub fade_out_sec: f32,
    pub gain_db: f32,
}

#[hdk_entry_types]
#[unit_enum(UnitEntryTypes)]
pub enum EntryTypes {
    #[entry_type(required_validations = 5)]
    FrequencyRecipe(FrequencyRecipe),
}

#[hdk_link_types]
pub enum LinkTypes {
    AllRecipes,
    RecipeRemix,
}

pub fn validate_recipe(recipe: &FrequencyRecipe) -> Result<(), String> {
    if recipe.title.trim().is_empty() || recipe.title.chars().count() > 160 {
        return Err("title must contain 1 to 160 characters".into());
    }
    if recipe.language.trim().is_empty() || recipe.language.chars().count() > 35 {
        return Err("language must contain 1 to 35 characters".into());
    }
    if recipe.tags.len() > 16 || recipe.tags.iter().any(|tag| tag.trim().is_empty() || tag.chars().count() > 32) {
        return Err("tags must contain at most 16 non-empty values of 32 characters or fewer".into());
    }
    if recipe.segments.is_empty() || recipe.segments.len() > MAX_SEGMENTS {
        return Err(format!("segments must contain 1 to {MAX_SEGMENTS} items"));
    }

    if let Some(offset) = recipe.binaural_offset_hz {
        if !offset.is_finite() || offset.abs() > MAX_BINAURAL_OFFSET_HZ {
            return Err(format!("binaural offset must be finite and at most {MAX_BINAURAL_OFFSET_HZ} Hz"));
        }
    }

    for (index, segment) in recipe.segments.iter().enumerate() {
        if !segment.hz.is_finite() || !(MIN_FREQUENCY_HZ..=MAX_FREQUENCY_HZ).contains(&segment.hz) {
            return Err(format!("segment {index} Hz must be between {MIN_FREQUENCY_HZ} and {MAX_FREQUENCY_HZ}"));
        }
        let half_offset = recipe.binaural_offset_hz.unwrap_or(0.0).abs() / 2.0;
        if segment.hz - half_offset < MIN_FREQUENCY_HZ || segment.hz + half_offset > MAX_FREQUENCY_HZ {
            return Err(format!("segment {index} binaural carriers are outside safe Hz bounds"));
        }
        if segment.duration_sec > 86_400 {
            return Err(format!("segment {index} duration cannot exceed 24 hours"));
        }
        if !segment.fade_in_sec.is_finite()
            || !segment.fade_out_sec.is_finite()
            || segment.fade_in_sec < 0.0
            || segment.fade_out_sec < 0.0
            || segment.fade_in_sec > segment.duration_sec as f32
            || segment.fade_out_sec > segment.duration_sec as f32
        {
            return Err(format!("segment {index} fades must be finite, non-negative, and no longer than its duration"));
        }
        if !segment.gain_db.is_finite() || !(-60.0..=0.0).contains(&segment.gain_db) {
            return Err(format!("segment {index} gain must be between -60 and 0 dB"));
        }
    }

    Ok(())
}

#[hdk_extern]
pub fn validate(op: Op) -> ExternResult<ValidateCallbackResult> {
    let validation = match op.flattened::<EntryTypes, LinkTypes>()? {
        FlatOp::CreateEntry(OpEntry::CreateEntry { app_entry, .. }) => match app_entry {
            EntryTypes::FrequencyRecipe(recipe) => validate_recipe(&recipe),
        },
        FlatOp::Link(OpLink::CreateLink { link_type, action }) => {
            if action.base_address == action.target_address {
                Err("recipe links cannot point to themselves".into())
            } else {
                match link_type {
                    LinkTypes::AllRecipes => {
                        let expected_base =
                            Path::from("resonance:all-recipes").path_entry_hash()?;
                        if EntryHash::try_from(action.base_address.clone()).ok() == Some(expected_base)
                            && ActionHash::try_from(action.target_address.clone()).is_ok()
                        {
                            Ok(())
                        } else {
                            Err("all-recipes links require the recipe index path and an ActionHash target".into())
                        }
                    }
                    LinkTypes::RecipeRemix => {
                        if ActionHash::try_from(action.base_address.clone()).is_ok()
                            && ActionHash::try_from(action.target_address.clone()).is_ok()
                        {
                            Ok(())
                        } else {
                            Err("remix links must connect ActionHash values".into())
                        }
                    }
                }
            }
        }
        _ => Ok(()),
    };

    match validation {
        Ok(()) => Ok(ValidateCallbackResult::Valid),
        Err(reason) => Ok(ValidateCallbackResult::Invalid(reason)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recipe(hz: f64) -> FrequencyRecipe {
        FrequencyRecipe {
            title: "Quiet night".into(),
            language: "en".into(),
            tags: vec!["sleep".into()],
            parent_hash: None,
            binaural_offset_hz: None,
            segments: vec![FrequencySegment {
                hz,
                duration_sec: 60,
                fade_in_sec: 2.0,
                fade_out_sec: 5.0,
                gain_db: -12.0,
            }],
        }
    }

    #[test]
    fn accepts_requested_presets_and_safe_segment_values() {
        for hz in [432.0, 528.0, 639.0, 741.0] {
            assert!(validate_recipe(&recipe(hz)).is_ok());
        }
    }

    #[test]
    fn rejects_out_of_range_and_non_finite_frequencies() {
        assert!(validate_recipe(&recipe(19.99)).is_err());
        assert!(validate_recipe(&recipe(20_000.01)).is_err());
        assert!(validate_recipe(&recipe(f64::NAN)).is_err());
    }

    #[test]
    fn rejects_invalid_fades_and_gain() {
        let mut invalid_fade = recipe(432.0);
        invalid_fade.segments[0].fade_in_sec = -0.1;
        assert!(validate_recipe(&invalid_fade).is_err());

        let mut excessive_fade = recipe(432.0);
        excessive_fade.segments[0].fade_out_sec = 61.0;
        assert!(validate_recipe(&excessive_fade).is_err());

        let mut excessive_gain = recipe(432.0);
        excessive_gain.segments[0].gain_db = 1.0;
        assert!(validate_recipe(&excessive_gain).is_err());
    }

    #[test]
    fn rejects_binaural_carriers_outside_safe_bounds() {
        let mut invalid = recipe(20.0);
        invalid.binaural_offset_hz = Some(2.0);
        assert!(validate_recipe(&invalid).is_err());
    }
}
