//! One SolidCraft design without its application: open it, change its parameters, get the mesh. Runs in a web worker,
//! which is thrown away if the engine panics.
use serde_json::{Value, json};
use solidcraft_doc::{Document, Model, PlacedBodies, world_state_reusing};
use solidcraft_io as io;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Design {
    document: Document,
    model: Model,
    placed: PlacedBodies,
}

fn error(error: impl std::fmt::Display) -> JsError {
    JsError::new(&error.to_string())
}

#[wasm_bindgen]
impl Design {
    /// Opens a file by the extension of its name: a design (JSON, or the container SolidCraft saves), or STEP, STL or
    /// 3MF as a design with that one import.
    #[wasm_bindgen(constructor)]
    pub fn new(file: &[u8], name: &str) -> Result<Design, JsError> {
        let import = if io::is_step_path(name) {
            let import = io::step_import_feature(file, name).map_err(error)?;
            Some((import.name, import.kind))
        } else if io::is_mesh_path(name) {
            let import = io::mesh_import_feature(file, name).map_err(error)?;
            Some((import.name, import.kind))
        } else {
            None
        };
        let document = match import {
            Some((feature, kind)) => {
                let mut document = Document { name: feature.clone(), ..Document::default() };
                document.add_feature(kind, Some(&feature)).map_err(error)?;
                document
            }
            None => io::read_imported_design(file).map_err(error)?,
        };
        let mut design = Design { document, model: Model::new(), placed: PlacedBodies::default() };
        design.model.evaluate(&design.document);
        Ok(design)
    }

    /// Changes parameters: `{"width": "40 mm"}`. Nothing changes when one of them is refused.
    pub fn change(&mut self, parameters: &str) -> Result<(), JsError> {
        let changes: serde_json::Map<String, Value> = serde_json::from_str(parameters).map_err(error)?;
        let changes = changes
            .into_iter()
            .map(|(name, value)| value.as_str().map(|value| (name, value.to_owned())).ok_or_else(|| JsError::new("a value must be text")))
            .collect::<Result<Vec<_>, _>>()?;
        self.document.change_params_atomic(&changes).map_err(error)?;
        self.model.evaluate(&self.document);
        Ok(())
    }

    /// `[{name, expression, value, unit, comment, source}]`, as JSON.
    pub fn parameters(&self) -> Result<String, JsError> {
        serde_json::to_string(&self.document.param_rows()).map_err(error)
    }

    /// The timeline steps that failed to build, as JSON.
    pub fn problems(&self) -> String {
        let failed = self.model.results.iter().filter_map(|step| step.error.as_ref().map(|error| format!("{}: {error}", step.name)));
        json!(failed.collect::<Vec<_>>()).to_string()
    }

    /// The design file as JSON.
    pub fn source(&self) -> Result<Vec<u8>, JsError> {
        io::write_design(&self.document).map_err(error)
    }

    /// Every body as one binary STL.
    pub fn stl(&mut self) -> Result<Vec<u8>, JsError> {
        let world = world_state_reusing(&self.document, &self.model.state(), &mut self.placed).map_err(error)?;
        let meshes = world.bodies.iter().map(|body| io::export_mesh(&body.body)).collect::<Result<Vec<_>, _>>().map_err(error)?;
        Ok(io::stl_binary(&meshes, &self.document.name))
    }
}
