import Foundation
import Mixpanel

class AutomaticProperties {
    private static let libraryPropertyKeys = ["mp_lib", "$lib_version"]
    static var peopleProperties: Dictionary<String, MixpanelType> = [:];

    /**
     Keeps only the library metadata (library name and version) from the given properties.
     Other init properties are registered as super properties on the instance instead.
     */
    static func setAutomaticProperties(_ properties: [String: Any]) {
        var libraryProperties = Dictionary<String, MixpanelType>()
        for key in libraryPropertyKeys {
            if let value = properties[key] {
                libraryProperties[key] = MixpanelTypeHandler.mixpanelTypeValue(value)
            }
        }
        peopleProperties = libraryProperties
    }
}
