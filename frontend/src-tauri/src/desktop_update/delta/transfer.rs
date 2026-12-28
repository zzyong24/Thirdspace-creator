//! 所有请求均受本次下载的同一截止时间约束。完整 200 交回原下载逻辑，不能接到一半的文件上。
use super::super::manifest::NETWORK;
use super::{Client, Emit, Instant, Release, Response, Result, INVALID};
use reqwest::{header, StatusCode};
use std::{io::Read, time::Duration};

pub(super) fn index(
    client: &Client,
    release: &Release,
    size: u64,
    deadline: Instant,
) -> Option<Vec<u8>> {
    let url = format!("{}.blocks", release.url);
    let response = client
        .get(&url)
        .timeout(
            deadline
                .checked_duration_since(Instant::now())?
                .min(Duration::from_secs(25)),
        )
        .header(header::ACCEPT_ENCODING, "identity")
        .send()
        .ok()?;
    if response.url().as_str() != url
        || response.status() != StatusCode::OK
        || response.content_length() != Some(size)
        || !identity(&response)
    {
        return None;
    }
    let mut bytes = Vec::with_capacity(size as usize);
    response.take(size + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 == size).then_some(bytes)
}
fn identity(r: &Response) -> bool {
    r.headers()
        .get(header::CONTENT_ENCODING)
        .is_none_or(|v| v.as_bytes().eq_ignore_ascii_case(b"identity"))
}

pub(super) struct Ranges<'a> {
    client: &'a Client,
    release: &'a Release,
    deadline: Instant,
    full: &'a mut Option<Response>,
    etag: Option<header::HeaderValue>,
    resumed: bool,
}

impl<'a> Ranges<'a> {
    pub(super) fn new(
        client: &'a Client,
        release: &'a Release,
        deadline: Instant,
        full: &'a mut Option<Response>,
    ) -> Self {
        Self {
            client,
            release,
            deadline,
            full,
            etag: None,
            resumed: false,
        }
    }

    fn request(&mut self, start: u64, end: u64) -> Result<Response> {
        let timeout = self
            .deadline
            .checked_duration_since(Instant::now())
            .ok_or(NETWORK)?;
        let mut req = self
            .client
            .get(&self.release.url)
            .header(header::ACCEPT_ENCODING, "identity")
            .header(header::RANGE, format!("bytes={start}-{}", end - 1))
            .timeout(timeout);
        if let Some(etag) = &self.etag {
            req = req.header(header::IF_RANGE, etag.clone());
        }
        let resp = req.send().map_err(|_| NETWORK)?;
        if resp.url().as_str() != self.release.url || !identity(&resp) {
            return Err(INVALID);
        }
        if resp.status().is_server_error()
            || matches!(
                resp.status(),
                StatusCode::REQUEST_TIMEOUT | StatusCode::TOO_MANY_REQUESTS
            )
        {
            return Err(NETWORK);
        }
        if resp.status() == StatusCode::OK && resp.content_length() == Some(self.release.size) {
            *self.full = Some(resp);
            return Err(INVALID);
        }
        let range = format!("bytes {start}-{}/{}", end - 1, self.release.size);
        if resp.status() != StatusCode::PARTIAL_CONTENT
            || resp.content_length() != Some(end - start)
            || resp
                .headers()
                .get(header::CONTENT_RANGE)
                .map(|v| v.as_bytes())
                != Some(range.as_bytes())
        {
            return Err(INVALID);
        }
        let etag = resp.headers().get(header::ETAG).ok_or(INVALID)?;
        let tag = etag.as_bytes();
        if tag.len() < 2
            || tag.len() > 256
            || tag[0] != b'"'
            || tag[tag.len() - 1] != b'"'
            || !tag[1..tag.len() - 1]
                .iter()
                .all(|&b| b == 0x21 || (0x23..=0x7e).contains(&b))
            || self.etag.as_ref().is_some_and(|old| old != etag)
        {
            return Err(INVALID);
        }
        self.etag = Some(etag.clone());
        Ok(resp)
    }

    pub(super) fn read(&mut self, mut start: u64, end: u64, emit: &mut Emit) -> Result<()> {
        if start == end {
            return Ok(());
        }
        let mut buf = vec![0; 128 * 1024];
        let mut response = self.request(start, end)?;
        while start < end {
            if Instant::now() >= self.deadline {
                return Err(NETWORK);
            }
            let take = (end - start).min(buf.len() as u64) as usize;
            match response.read(&mut buf[..take]) {
                Ok(0) | Err(_) if !self.resumed => {
                    // 整次增量下载只续传一次，保留已校验的区间前缀。
                    self.resumed = true;
                    response = self.request(start, end)?;
                }
                Ok(0) | Err(_) => return Err(NETWORK),
                Ok(n) => {
                    emit(&buf[..n])?;
                    start += n as u64;
                }
            }
        }
        Ok(())
    }
}
