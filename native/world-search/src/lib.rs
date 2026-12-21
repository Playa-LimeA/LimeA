//! Candidate retrieval only. The renderer checks substrings and ranks the matching public fields.
use napi::{Env, Error, Result, Task, bindgen_prelude::AsyncTask};
use napi_derive::napi;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use tantivy::{
    Index, IndexReader, IndexWriter, ReloadPolicy, Term,
    collector::DocSetCollector,
    doc,
    query::{BooleanQuery, Query, TermQuery},
    schema::{FAST, Field, INDEXED, IndexRecordOption, Schema, TextFieldIndexing, TextOptions},
    tokenizer::NgramTokenizer,
};

struct Catalog {
    id: Field,
    text: Field,
    reader: IndexReader,
    writer: IndexWriter,
}

impl Catalog {
    fn create() -> tantivy::Result<Self> {
        let mut schema = Schema::builder();
        let id = schema.add_u64_field("id", INDEXED | FAST);
        let options = TextFieldIndexing::default()
            .set_tokenizer("grams")
            .set_index_option(IndexRecordOption::Basic);
        let text =
            schema.add_text_field("text", TextOptions::default().set_indexing_options(options));
        let index = Index::create_in_ram(schema.build());
        index
            .tokenizers()
            .register("grams", NgramTokenizer::new(1, 2, false)?);
        Ok(Self {
            id,
            text,
            reader: index
                .reader_builder()
                .reload_policy(ReloadPolicy::Manual)
                .try_into()?,
            writer: index.writer_with_num_threads(1, 16_000_000)?,
        })
    }

    fn run(
        &mut self,
        ids: &[u32],
        texts: &[String],
        terms: &[String],
    ) -> tantivy::Result<Vec<u32>> {
        let initial = self.reader.searcher().num_docs() == 0;
        for (&id, text) in ids.iter().zip(texts) {
            if !initial {
                self.writer
                    .delete_term(Term::from_field_u64(self.id, u64::from(id)));
            }
            if !text.is_empty() {
                self.writer
                    .add_document(doc!(self.id => u64::from(id), self.text => text.as_str()))?;
            }
        }
        if !ids.is_empty() {
            self.writer.commit()?;
            self.reader.reload()?;
        }
        // A substring must contain every adjacent pair. Single-character words need a unigram.
        let mut grams = HashSet::new();
        for term in terms {
            let chars: Vec<char> = term.chars().collect();
            if chars.len() == 1 {
                grams.insert(term.clone());
            }
            for pair in chars.windows(2) {
                grams.insert(pair.iter().collect());
            }
        }
        if grams.is_empty() {
            return Ok(vec![]);
        }
        let query = BooleanQuery::intersection(
            grams
                .into_iter()
                .map(|gram| {
                    Box::new(TermQuery::new(
                        Term::from_field_text(self.text, &gram),
                        IndexRecordOption::Basic,
                    )) as Box<dyn Query>
                })
                .collect(),
        );
        let searcher = self.reader.searcher();
        let columns = searcher
            .segment_readers()
            .iter()
            .map(|s| s.fast_fields().u64("id"))
            .collect::<tantivy::Result<Vec<_>>>()?;
        let mut rows = Vec::new();
        for address in searcher.search(&query, &DocSetCollector)? {
            if let Some(row) = columns[address.segment_ord as usize].first(address.doc_id) {
                rows.push(row as u32);
            }
        }
        rows.sort_unstable();
        Ok(rows)
    }
}

#[napi]
#[derive(Default)]
pub struct WorldIndex {
    catalog: Arc<Mutex<Option<Catalog>>>,
}

#[napi]
impl WorldIndex {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    #[napi]
    pub fn search(
        &self,
        ids: Vec<u32>,
        texts: Vec<String>,
        terms: Vec<String>,
    ) -> AsyncTask<Lookup> {
        AsyncTask::new(Lookup {
            catalog: self.catalog.clone(),
            ids,
            texts,
            terms,
        })
    }
}

pub struct Lookup {
    catalog: Arc<Mutex<Option<Catalog>>>,
    ids: Vec<u32>,
    texts: Vec<String>,
    terms: Vec<String>,
}

impl Task for Lookup {
    type Output = Vec<u32>;
    type JsValue = Vec<u32>;

    fn compute(&mut self) -> Result<Self::Output> {
        std::panic::catch_unwind(|| -> tantivy::Result<_> {
            let mut guard = self.catalog.lock().expect("world index unavailable");
            if guard.is_none() {
                *guard = Some(Catalog::create()?);
            }
            guard
                .as_mut()
                .unwrap()
                .run(&self.ids, &self.texts, &self.terms)
        })
        .map_err(|_| Error::from_reason("world search failed"))?
        .map_err(|e| Error::from_reason(e.to_string()))
    }

    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}
