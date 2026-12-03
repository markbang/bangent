# kotlinx.serialization keeps generated serializers through its own rules.
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}

# The app resolves its own @Serializable companions reflectively.
-keepattributes RuntimeVisibleAnnotations,AnnotationDefault
-keepclassmembers class dev.bangent.app.** {
    *** Companion;
}
-keepclasseswithmembers class dev.bangent.app.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class dev.bangent.app.**$$serializer { *; }
