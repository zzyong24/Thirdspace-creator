use super::*;
use sha2::{Digest as _, Sha256 as Reference};
use std::io::{Seek as _, Write as _};

fn fixture(bytes: &[u8]) -> File {
    let mut file = tempfile::tempfile().unwrap();
    file.write_all(bytes).unwrap();
    file.rewind().unwrap();
    file
}

#[test]
fn digest_matches_the_original_across_lengths_and_leading_zeros() {
    let data: Vec<u8> = (0..=255).cycle().take(MAX_BLOCK).collect();
    for n in (0..=256).chain([65535, 65536, 131071, 131072, MAX_BLOCK]) {
        let bytes = &data[..n];
        assert_eq!(checksum(bytes), format!("{:x}", Reference::digest(bytes)));
    }
}

#[test]
fn every_split_of_the_marker_keeps_exact_block_offsets() {
    for overlap in 0..=MARKER.len() {
        let mut data = vec![3; 128 * 1024 - overlap];
        data.extend_from_slice(MARKER);
        let end = data.len();
        data.extend_from_slice(MARKER);
        let tail = data.len();
        data.extend_from_slice(b"last");
        let found = scan(&mut fixture(&data), &mut |_| Ok(())).unwrap();
        assert_eq!(found.len(), 3);
        for (offset, stop) in [(0, end), (end, tail), (tail, data.len())] {
            let key = format!("{:x}", Reference::digest(&data[offset..stop]));
            assert_eq!(found[&key], (offset as u64, stop - offset));
        }
    }
}

#[test]
fn bounded_scan_counts_tail_and_respects_cancellation() {
    let mut data = MARKER.repeat(MAX_COUNT);
    assert!(scan(&mut fixture(&data), &mut |_| Ok(())).is_ok());
    data.push(1);
    assert_eq!(scan(&mut fixture(&data), &mut |_| Ok(())), Err(INVALID));
    let data = vec![11; MAX_BLOCK + 1];
    assert!(scan(&mut fixture(&data[..MAX_BLOCK]), &mut |_| Ok(())).is_ok());
    assert_eq!(scan(&mut fixture(&data), &mut |_| Ok(())), Err(INVALID));
    let mut calls = 0;
    let status = scan(&mut fixture(&data), &mut |_| {
        calls += 1;
        if calls == 2 {
            Err("cancelled")
        } else {
            Ok(())
        }
    });
    assert_eq!(status, Err("cancelled"));
    assert_eq!(calls, 2);
}
