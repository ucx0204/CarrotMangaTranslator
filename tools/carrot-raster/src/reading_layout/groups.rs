//! Ordered disjoint sets. The first item in scan order is always the
//! representative, also when edges are visited in spatial order.
pub(super) struct Groups {
    parents: Vec<usize>,
}

impl Groups {
    pub fn new(size: usize) -> Self {
        Self {
            parents: (0..size).collect(),
        }
    }

    pub fn find(&mut self, mut i: usize) -> usize {
        while self.parents[i] != i {
            self.parents[i] = self.parents[self.parents[i]];
            i = self.parents[i];
        }
        i
    }

    pub fn join(&mut self, a: usize, b: usize) {
        let left = self.find(a);
        let right = self.find(b);
        if left != right {
            self.parents[left.max(right)] = left.min(right);
        }
    }

    pub fn members(mut self) -> Vec<Vec<usize>> {
        let mut result: Vec<Vec<usize>> = Vec::new();
        let mut slots = vec![0; self.parents.len()];
        for i in 0..self.parents.len() {
            let root = self.find(i);
            if i == root {
                slots[i] = result.len();
                result.push(Vec::new());
            }
            result[slots[root]].push(i);
        }
        result
    }
}
