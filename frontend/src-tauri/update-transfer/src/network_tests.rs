//! 仅临时回环 HTTP 测试。产品传输器限定 HTTPS 和壳内固定包目录。
use super::{accepted_range, strong, Https, Resume, Transport};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
};
use url::Url;

#[test]
fn native_transport_sends_if_range_without_auth_and_does_not_follow_redirect() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = Url::parse(&format!(
        "http://{}/example",
        listener.local_addr().unwrap()
    ))
    .unwrap();
    // 正式入口先验证协议，本地监听端口也不得走明文。
    assert!(Https::new().unwrap().get(&url, None).is_err());
    let server = std::thread::spawn(move || {
        for response in [
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 3-5/6\r\nETag: \"stable\"\r\nContent-Length: 3\r\nConnection: close\r\n\r\ndef",
            "HTTP/1.1 302 Found\r\nLocation: /redirect\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ] {
            let (mut socket,_)=listener.accept().unwrap();
            let headers=BufReader::new(&socket).lines().map(Result::unwrap)
                .take_while(|line|!line.is_empty()).collect::<Vec<_>>().join("\n").to_lowercase();
            assert!(headers.starts_with("get /example "));
            assert!(headers.contains("range: bytes=3-"));
            assert!(headers.contains("if-range: \"stable\""));
            assert!(headers.contains("accept-encoding: identity"));
            assert!(!headers.contains("authorization:"));
            assert!(!headers.contains("cookie:"));
            socket.write_all(response.as_bytes()).unwrap();
        }
    });
    let client = Https(
        Https::builder()
            .no_proxy()
            .https_only(false)
            .build()
            .unwrap(),
    );
    let resume = Resume {
        offset: 3,
        etag: "\"stable\"",
    };
    let mut response = client.get(&url, Some(resume)).unwrap();
    assert!(accepted_range(&response, resume, 6));
    let mut buf = String::new();
    response.body.read_to_string(&mut buf).unwrap();
    assert_eq!(buf, "def");
    assert_eq!(client.get(&url, Some(resume)).unwrap().status, 302);
    server.join().unwrap();
}

#[test]
fn rejects_non_opaque_etags() {
    assert!(strong("\"abc\""));
    for tag in [
        "",
        "abc",
        "W/\"abc\"",
        "\"a\", \"b\"",
        "\"a\nb\"",
        "\"a b\"",
    ] {
        assert!(!strong(tag));
    }
}
