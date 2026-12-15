//! 仅供本地行为对照实验，不链接到业务 Core。
use std::cell::Cell;

thread_local! {
    static INPUT: Cell<[u8; 128]> = const { Cell::new([0; 128]) };
}

#[no_mangle]
pub extern "C" fn input() -> *mut u8 {
    INPUT.with(|buffer| buffer.as_ptr().cast())
}

#[no_mangle]
pub extern "C" fn classify(len: usize) -> u32 {
    if len > 128 {
        return 0;
    }
    // 无导入、无共享内存，调用期间宿主无法改写固定缓冲区。
    let bytes = unsafe { core::slice::from_raw_parts(input(), len) };
    match core::str::from_utf8(bytes) {
        Ok("sending" | "reply") => 1,
        Ok("uploading" | "prepared" | "上传5张图片" | "填写核验提示词" | "检查发送授权") => 2,
        Ok(_) => 3,
        Err(_) => 0,
    }
}
