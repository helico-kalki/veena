/// Small deterministic RNG (xorshift64*) so shuffle works in wasm without host entropy.

#[derive(Clone, Debug)]
pub struct Rng {
    state: u64,
}

impl Rng {
    pub fn new(seed: u64) -> Self {
        let state = if seed == 0 { 0x9E37_79B9_7F4A_7C15 } else { seed };
        Self { state }
    }

    pub fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    pub fn next_bound(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            (self.next_u64() % (n as u64)) as usize
        }
    }
}

/// In-place Fisher-Yates shuffle.
pub fn shuffle<T>(rng: &mut Rng, slice: &mut [T]) {
    if slice.len() < 2 {
        return;
    }
    for i in (1..slice.len()).rev() {
        let j = rng.next_bound(i + 1);
        slice.swap(i, j);
    }
}

/// Weighted shuffle (Efraimidis-Spirakis): items with a larger weight are more
/// likely to be placed earlier. Equal weights behave like a normal shuffle.
pub fn weighted_shuffle<T: Clone, F>(rng: &mut Rng, slice: &mut [T], weight: F)
where
    F: Fn(&T) -> f64,
{
    let n = slice.len();
    if n < 2 {
        return;
    }
    let mut keys: Vec<(f64, usize)> = Vec::with_capacity(n);
    for (i, item) in slice.iter().enumerate() {
        let w = weight(item);
        let w = if w.is_finite() && w > 0.0 { w } else { 1.0 };
        // Uniform value in (0, 1), then key = ln(u) / weight.
        let u = ((rng.next_u64() >> 11) as f64 + 0.5) / 9_007_199_254_740_992.0;
        keys.push((u.ln() / w, i));
    }
    keys.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let original = slice.to_vec();
    for (dst, (_, src)) in keys.into_iter().enumerate() {
        slice[dst] = original[src].clone();
    }
}
