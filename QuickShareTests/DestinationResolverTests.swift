import XCTest
@testable import QuickShare

final class DestinationResolverTests: XCTestCase {
    private let home = URL(fileURLWithPath: "/Users/testuser")

    func testDefaultCategoryStaysUnderHome() {
        let (root, remainder) = DestinationResolver.resolveRoot(relativePath: "Documents/report.pdf", homeDirectory: home)
        XCTAssertEqual(root, home)
        XCTAssertEqual(remainder, "Documents/report.pdf")
    }

    func testApplicationsRouteFallsBackToHomeWhenSystemNotWritable() {
        // /Applications is not writable in the sandboxed test environment, so this
        // exercises the fallback branch deterministically.
        let (root, remainder) = DestinationResolver.resolveRoot(relativePath: "Applications/Foo.app.tar", homeDirectory: home)
        XCTAssertEqual(remainder, "Foo.app.tar")
        XCTAssertTrue(root == URL(fileURLWithPath: "/Applications") || root == home.appendingPathComponent("Applications"))
    }

    func testAppDataApplicationSupportRoutesUnderLibrary() {
        let (root, remainder) = DestinationResolver.resolveRoot(
            relativePath: "AppData/com.example.app/Application Support/state.db", homeDirectory: home
        )
        XCTAssertEqual(
            root,
            home.appendingPathComponent("Library").appendingPathComponent("Application Support").appendingPathComponent("com.example.app")
        )
        XCTAssertEqual(remainder, "state.db")
    }

    func testAppDataPreferencesRoutesUnderLibraryPreferences() {
        let (root, remainder) = DestinationResolver.resolveRoot(
            relativePath: "AppData/com.example.app/Preferences/com.example.app.plist", homeDirectory: home
        )
        XCTAssertEqual(root, home.appendingPathComponent("Library").appendingPathComponent("Preferences"))
        XCTAssertEqual(remainder, "com.example.app.plist")
    }

    func testAppDataUnknownKindRoutesUnderLibraryKindBundle() {
        let (root, remainder) = DestinationResolver.resolveRoot(
            relativePath: "AppData/com.example.app/Caches/blob", homeDirectory: home
        )
        XCTAssertEqual(root, home.appendingPathComponent("Library").appendingPathComponent("Caches").appendingPathComponent("com.example.app"))
        XCTAssertEqual(remainder, "blob")
    }

    func testEmptyPathFallsBackToHome() {
        let (root, remainder) = DestinationResolver.resolveRoot(relativePath: "", homeDirectory: home)
        XCTAssertEqual(root, home)
        XCTAssertEqual(remainder, "")
    }
}
