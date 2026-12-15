//! 固定来源的整取与续传。不开启自动重定向、自动解压或客户端重试。
use crate::Error;
use reqwest::{blocking::Client, header};
use std::{io::Read, time::Duration};
use url::Url;

#[derive(Debug, Clone, Copy)]
pub struct Resume<'a> {
    pub offset: u64,
    pub etag: &'a str,
}

pub struct Response {
    pub status: u16,
    pub etag: Option<String>,
    pub content_range: Option<String>,
    pub content_length: Option<u64>,
    pub body: Box<dyn Read>,
}

impl Response {
    pub fn complete(body: impl Read + 'static) -> Self {
        Self {
            status: 200,
            etag: None,
            content_range: None,
            content_length: None,
            body: Box::new(body),
        }
    }
}

pub trait Transport {
    fn get(&self, url: &Url, resume: Option<Resume<'_>>) -> Result<Response, Error>;
}

pub(super) struct Https(Client);

impl Https {
    pub fn new() -> Result<Self, Error> {
        Self::builder()
            .build()
            .map(Self)
            .map_err(|_| Error::Network)
    }

    fn builder() -> reqwest::blocking::ClientBuilder {
        Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .no_gzip()
            .no_brotli()
            .no_deflate()
            .no_zstd()
            // 阻塞客户端对连接及每次读写单独计时，长下载不被固定总期限截断。
            .connect_timeout(Duration::from_secs(120))
            .timeout(Duration::from_secs(120))
    }
}

impl Transport for Https {
    fn get(&self, url: &Url, resume: Option<Resume<'_>>) -> Result<Response, Error> {
        let mut request = self
            .0
            .get(url.clone())
            .header(header::ACCEPT_ENCODING, "identity");
        if let Some(range) = resume {
            request = request
                .header(header::RANGE, format!("bytes={}-", range.offset))
                .header(header::IF_RANGE, range.etag);
        }
        let response = request.send().map_err(|_| Error::Network)?;
        let headers = response.headers();
        if headers
            .get(header::CONTENT_ENCODING)
            .is_some_and(|value| value != "identity")
        {
            return Err(Error::Integrity);
        }
        let text = |name| {
            headers
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned)
        };
        Ok(Response {
            status: response.status().as_u16(),
            etag: text(header::ETAG),
            content_range: text(header::CONTENT_RANGE),
            content_length: response.content_length(),
            body: Box::new(response),
        })
    }
}

/// 弱标签、列表、换行及超长值都不能成为后续 If-Range 请求头。
pub(super) fn strong(tag: &str) -> bool {
    let bytes = tag.as_bytes();
    (2..=1024).contains(&bytes.len())
        && bytes[0] == b'"'
        && bytes[bytes.len() - 1] == b'"'
        && bytes[1..bytes.len() - 1]
            .iter()
            .all(|b| matches!(b, 0x21 | 0x23..=0x7e))
}

pub(super) fn accepted_range(response: &Response, resume: Resume<'_>, size: u64) -> bool {
    response.status == 206
        && response.etag.as_deref() == Some(resume.etag)
        && response.content_range.as_deref()
            == Some(&format!("bytes {}-{}/{}", resume.offset, size - 1, size))
        && response
            .content_length
            .map_or(true, |n| n == size - resume.offset)
}

pub(super) fn check_full(response: &Response, size: u64) -> Result<(), Error> {
    match response.status {
        200 if response.content_range.is_none()
            && response.content_length.map_or(true, |n| n == size) =>
        {
            Ok(())
        }
        200 | 206 => Err(Error::Integrity),
        404 | 410 => Err(Error::Unavailable),
        _ => Err(Error::Network),
    }
}

#[cfg(test)]
#[path = "network_tests.rs"]
mod tests;
