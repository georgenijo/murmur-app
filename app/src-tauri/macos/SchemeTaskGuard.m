// WebKit raises an Objective-C exception when a URL-scheme task is answered
// after its web view closed ("This task has already been stopped"). wry answers
// IPC on worker threads and wraps those calls in `objc2::exception::catch`, but
// release builds use `panic = "abort"`: the exception cannot unwind through the
// Rust frames in between, so it aborts the app. Catching it inside the method
// itself leaves nothing to unwind, which makes closing a web view safe while a
// command is still in flight.
#import <Foundation/Foundation.h>
#import <objc/runtime.h>

static BOOL MurmurGuardMethod(Class cls, SEL selector, BOOL hasArgument) {
    Method method = class_getInstanceMethod(cls, selector);
    if (method == NULL || method_getNumberOfArguments(method) != (hasArgument ? 3u : 2u)) {
        return NO;
    }
    char result[8] = {0};
    method_getReturnType(method, result, sizeof(result));
    if (result[0] != 'v') {
        return NO;
    }
    IMP original = method_getImplementation(method);
    IMP guarded;
    if (hasArgument) {
        guarded = imp_implementationWithBlock(^(id self, void *argument) {
            @try {
                ((void (*)(id, SEL, void *))original)(self, selector, argument);
            } @catch (NSException *exception) {
                (void)exception;
            }
        });
    } else {
        guarded = imp_implementationWithBlock(^(id self) {
            @try {
                ((void (*)(id, SEL))original)(self, selector);
            } @catch (NSException *exception) {
                (void)exception;
            }
        });
    }
    // Adds an override when the method is inherited, so a superclass shared
    // with other code is never changed.
    if (!class_addMethod(cls, selector, guarded, method_getTypeEncoding(method))) {
        method_setImplementation(method, guarded);
    }
    return YES;
}

/// Guard every answer method of `className`. Returns NO, possibly after guarding
/// some of them, when the class no longer has the shape this expects.
BOOL murmur_guard_scheme_task_class(const char *className) {
    Class cls = objc_getClass(className);
    return cls != Nil
        && MurmurGuardMethod(cls, @selector(didReceiveResponse:), YES)
        && MurmurGuardMethod(cls, @selector(didReceiveData:), YES)
        && MurmurGuardMethod(cls, @selector(didFinish), NO)
        && MurmurGuardMethod(cls, @selector(didFailWithError:), YES);
}
