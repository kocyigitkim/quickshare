import XCTest
@testable import QuickShare

final class PathSanitizerTests: XCTestCase {
    private let root = URL(fileURLWithPath: "/tmp/quickshare-root")

    func testResolvesSimpleRelativePath() throws {
        let resolved = try PathSanitizer.resolve(relativePath: "Documents/report.pdf", root: root)
        XCTAssertEqual(resolved, root.appendingPathComponent("Documents").appendingPathComponent("report.pdf"))
    }

    func testRejectsParentDirectoryTraversal() {
        XCTAssertThrowsError(try PathSanitizer.resolve(relativePath: "../../etc/passwd", root: root))
    }

    func testRejectsTraversalHiddenMidPath() {
        XCTAssertThrowsError(try PathSanitizer.resolve(relativePath: "Documents/../../../etc/passwd", root: root))
    }

    func testRejectsEmptyPath() {
        XCTAssertThrowsError(try PathSanitizer.resolve(relativePath: "", root: root))
    }

    func testRejectsPathOfOnlyDotsAndSlashes() {
        XCTAssertThrowsError(try PathSanitizer.resolve(relativePath: "./.././.", root: root))
    }

    func testIgnoresCurrentDirectoryComponents() throws {
        let resolved = try PathSanitizer.resolve(relativePath: "./Documents/./report.pdf", root: root)
        XCTAssertEqual(resolved, root.appendingPathComponent("Documents").appendingPathComponent("report.pdf"))
    }

    func testCollapsesRedundantSlashes() throws {
        let resolved = try PathSanitizer.resolve(relativePath: "Documents//report.pdf", root: root)
        XCTAssertEqual(resolved, root.appendingPathComponent("Documents").appendingPathComponent("report.pdf"))
    }

    func testResultStaysUnderRootForAdversarialInputs() {
        let adversarialPaths = [
            "..",
            "../",
            "a/../../b",
            "%2e%2e/%2e%2e/etc/passwd", // not decoded as traversal — treated as literal component, must stay contained
        ]
        for path in adversarialPaths {
            if let resolved = try? PathSanitizer.resolve(relativePath: path, root: root) {
                XCTAssertTrue(
                    resolved.path.hasPrefix(root.path + "/"),
                    "Resolved \(resolved.path) escaped root for input \(path)"
                )
            }
        }
    }
}
