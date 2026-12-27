//! GridCraft asks the browser for the time, and a drawer has neither. Its day is the one the
//! workbook was last saved on, so that a page always looks the same.
use std::cell::Cell;

thread_local! {
    static NOW: Cell<f64> = const { Cell::new(0.0) };
}

pub struct Date;

impl Date {
    /// Milliseconds since 1970.
    pub fn now() -> f64 {
        NOW.get()
    }

    pub fn set(milliseconds: f64) {
        NOW.set(milliseconds);
    }
}
