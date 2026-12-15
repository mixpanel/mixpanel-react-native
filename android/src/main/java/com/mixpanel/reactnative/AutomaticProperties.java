package com.mixpanel.reactnative;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Iterator;

public class AutomaticProperties {
    private static final String[] LIBRARY_PROPERTY_KEYS = {"mp_lib", "$lib_version"};
    private static JSONObject sAutomaticProperties;

    /**
     * Keeps only the library metadata (library name and version) from the given properties.
     * Other init properties are registered as super properties on the instance instead.
     */
    public static void setAutomaticProperties(JSONObject properties) throws JSONException {
        JSONObject libraryProperties = new JSONObject();
        if (properties != null) {
            for (String key : LIBRARY_PROPERTY_KEYS) {
                if (properties.has(key)) {
                    libraryProperties.put(key, properties.get(key));
                }
            }
        }
        sAutomaticProperties = libraryProperties;
    }

    /**
     * This method will append library properties to the default properties.
     */
    public static void appendLibraryProperties(JSONObject properties) throws JSONException {
        if (properties == null) {
            properties = new JSONObject();
        }

        if (sAutomaticProperties != null) {
            // merge automatic properties without replacing values passed by the caller
            for (Iterator<String> keys = sAutomaticProperties.keys(); keys.hasNext();) {
                String key = keys.next();
                if (!properties.has(key)) {
                    properties.put(key, sAutomaticProperties.get(key));
                }
            }
        }
    }
}
