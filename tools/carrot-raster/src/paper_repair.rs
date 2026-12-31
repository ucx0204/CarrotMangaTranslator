//! Native paper repair processing.
pub mod caption;
pub mod column;
pub mod ellipsis;
pub mod hatch;
pub mod jpeg;
pub mod repeat;
pub mod rim;
pub mod shade;
#[cfg(test)]
mod tests;

fn letter_body(part: crate::Component) -> bool {
    part.width().min(part.height()) >= 3 && part.width().max(part.height()) >= 7 && part.area >= 18
}
